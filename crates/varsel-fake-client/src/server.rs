use std::io;
use std::net::{Ipv4Addr, SocketAddr};
use std::sync::Arc;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Request, State as Shared};
use axum::http::{Method, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::serve::Listener;
use base64::prelude::{BASE64_STANDARD, BASE64_URL_SAFE_NO_PAD, Engine};
use serde_json::{Value, json};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::{ServerConfig, crypto, pki_types::PrivatePkcs8KeyDer};
use tokio_rustls::server::TlsStream;

use crate::State;

pub fn random_text() -> String {
    let key = rcgen::KeyPair::generate().unwrap().serialize_der();
    BASE64_URL_SAFE_NO_PAD.encode(&key[key.len() - 16..])
}

pub async fn listen(state: Arc<State>) -> (u16, JoinHandle<()>) {
    let tcp = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let port = tcp.local_addr().unwrap().port();

    // The real certificate isn't made for 127.0.0.1 either.
    let made = rcgen::generate_simple_self_signed(["rclient".to_owned()]).unwrap();
    let key = PrivatePkcs8KeyDer::from(made.signing_key.serialize_der());
    let config =
        ServerConfig::builder_with_provider(Arc::new(crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![made.cert.der().clone()], key.into())
            .unwrap();
    let listener = TlsListener {
        tcp,
        tls: TlsAcceptor::from(Arc::new(config)),
    };

    let app = Router::new()
        .route("/", axum::routing::get(events))
        .fallback(answer)
        .layer(middleware::from_fn_with_state(
            state.clone(),
            check_password,
        ))
        .with_state(state);
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (port, server)
}

struct TlsListener {
    tcp: TcpListener,
    tls: TlsAcceptor,
}

impl Listener for TlsListener {
    type Io = TlsStream<TcpStream>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let Ok((stream, address)) = self.tcp.accept().await else {
                continue;
            };
            if let Ok(stream) = self.tls.accept(stream).await {
                return (stream, address);
            }
        }
    }

    fn local_addr(&self) -> io::Result<Self::Addr> {
        self.tcp.local_addr()
    }
}

async fn check_password(
    Shared(state): Shared<Arc<State>>,
    request: Request,
    next: Next,
) -> Response {
    let login = BASE64_STANDARD.encode(format!("riot:{}", state.password));
    let sent = request.headers().get(header::AUTHORIZATION);
    if sent.is_some_and(|sent| *sent == *format!("Basic {login}")) {
        next.run(request).await
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

async fn answer(Shared(state): Shared<Arc<State>>, request: Request) -> Response {
    thaw(&state).await;
    let method = request.method().clone();
    if method == Method::GET {
        // Some of League's answers depend on what comes after the question mark.
        return read(&state, &request.uri().to_string()).await;
    }
    let path = request.uri().path().to_owned();
    let key = (method, path);
    let json = request.headers().get(header::CONTENT_TYPE);
    let json = json.is_some_and(|kind| kind == "application/json");
    let body = to_bytes(request.into_body(), usize::MAX).await.unwrap();
    // Like the real client, it takes nothing that isn't marked as JSON.
    let body = json.then(|| serde_json::from_slice(&body).unwrap());
    state.bodies.lock().unwrap().push(body);
    state.calls.lock().unwrap().push(key.clone());
    let set = state.responses.lock().unwrap().get(&key).cloned();
    let Some(set) = set else {
        return StatusCode::NO_CONTENT.into_response();
    };
    let mut response = Response::builder().status(set.status);
    if let Some(location) = set.location {
        response = response.header(header::LOCATION, location);
    }
    response.body(Body::empty()).unwrap()
}

/// Waits while the client is frozen.
async fn thaw(state: &State) {
    let _ = state.frozen.subscribe().wait_for(|frozen| !frozen).await;
}

async fn read(state: &State, path: &str) -> Response {
    state.asked.send_modify(|asked| asked.push(path.to_owned()));
    let failure = state.failures.lock().unwrap().get(path).copied();
    let body = state.data.lock().unwrap().get(path).cloned();
    let delay = *state.reading_delay.lock().unwrap();
    tokio::time::sleep(delay).await;
    if let Some(status) = failure {
        return StatusCode::from_u16(status).unwrap().into_response();
    }
    match body {
        Some(value) => axum_json(StatusCode::OK, &value),
        None => axum_json(
            StatusCode::NOT_FOUND,
            &json!({ "errorCode": "RPC_ERROR", "httpStatus": 404 }),
        ),
    }
}

fn axum_json(status: StatusCode, value: &Value) -> Response {
    let kind = [(header::CONTENT_TYPE, "application/json")];
    (status, kind, value.to_string()).into_response()
}

async fn events(Shared(state): Shared<Arc<State>>, upgrade: WebSocketUpgrade) -> Response {
    upgrade
        .protocols(["wamp"])
        .on_upgrade(move |socket| send_events(state, socket))
}

async fn send_events(state: Arc<State>, mut socket: WebSocket) {
    let greeting = json!([0, "session", 1, "fake client"]).to_string();
    if socket.send(Message::Text(greeting.into())).await.is_err() {
        return;
    }
    // Nothing is sent until the other side asks for it.
    loop {
        let Some(Ok(message)) = socket.recv().await else {
            return;
        };
        if matches!(&message, Message::Text(text) if text.as_str() == r#"[5,"OnJsonApiEvent"]"#) {
            break;
        }
    }
    let delay = *state.subscription_delay.lock().unwrap();
    tokio::time::sleep(delay).await;
    let (sender, mut waiting) = mpsc::unbounded_channel();
    state.listeners.lock().unwrap().push(sender);
    let mut frozen = state.frozen.subscribe();
    drop(state);
    // The real client sends an empty message now and then.
    let _ = socket.send(Message::Text(String::new().into())).await;
    while let Some(event) = waiting.recv().await {
        let _ = frozen.wait_for(|frozen| !frozen).await;
        if socket.send(Message::Text(event.into())).await.is_err() {
            return;
        }
    }
}
