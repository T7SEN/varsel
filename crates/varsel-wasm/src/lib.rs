//! `varsel-protocol` for the phone's browser. Errors are thrown as short text.

use varsel_protocol as protocol;
use wasm_bindgen::prelude::wasm_bindgen;

type Result<T> = std::result::Result<T, String>;

fn text(error: protocol::Error) -> String {
    error.to_string()
}

fn key(bytes: &[u8]) -> Result<[u8; 32]> {
    let key = bytes.try_into();
    key.map_err(|_| "a public key has 32 bytes".to_owned())
}

#[wasm_bindgen]
pub struct Identity(protocol::Identity);

#[wasm_bindgen]
impl Identity {
    pub fn generate() -> Result<Identity> {
        protocol::Identity::generate().map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = fromBytes)]
    pub fn from_bytes(bytes: &[u8]) -> Result<Identity> {
        let bytes = bytes.try_into();
        let bytes = bytes.map_err(|_| "a saved identity has 64 bytes".to_owned())?;
        Ok(Self(protocol::Identity::from_bytes(bytes)))
    }

    /// The private keys, for saving on this device only.
    #[wasm_bindgen(js_name = toBytes)]
    pub fn to_bytes(&self) -> Vec<u8> {
        self.0.to_bytes().into()
    }

    #[wasm_bindgen(js_name = noisePublic)]
    pub fn noise_public(&self) -> Vec<u8> {
        self.0.noise_public().into()
    }

    #[wasm_bindgen(js_name = signPublic)]
    pub fn sign_public(&self) -> Vec<u8> {
        self.0.sign_public().into()
    }

    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.0.sign(message).into()
    }

    #[wasm_bindgen(js_name = deviceId)]
    pub fn device_id(&self) -> String {
        self.0.device_id().into()
    }

    /// The payload that introduces this phone while pairing.
    pub fn intro(&self, device_name: &str) -> Result<Vec<u8>> {
        let intro = protocol::PhoneIntro::new(&self.0, device_name);
        serde_json::to_vec(&intro).map_err(|error| error.to_string())
    }
}

#[wasm_bindgen]
pub struct Invite(protocol::Invite);

#[wasm_bindgen]
impl Invite {
    pub fn create(pc: &Identity) -> Result<Invite> {
        protocol::Invite::new(&pc.0).map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = fromFragment)]
    pub fn from_fragment(fragment: &str) -> Result<Invite> {
        let read = protocol::Invite::from_fragment(fragment);
        read.map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = toFragment)]
    pub fn to_fragment(&self) -> String {
        self.0.to_fragment()
    }

    #[wasm_bindgen(getter, js_name = pcPublic)]
    pub fn pc_public(&self) -> Vec<u8> {
        self.0.pc_public.into()
    }

    #[wasm_bindgen(getter)]
    pub fn slot(&self) -> String {
        self.0.slot.clone()
    }
}

#[wasm_bindgen]
pub struct CodeKeys(protocol::CodeKeys);

#[wasm_bindgen]
impl CodeKeys {
    #[wasm_bindgen(getter)]
    pub fn slot(&self) -> String {
        self.0.slot.clone()
    }
}

/// Slow on purpose, and it takes 64 MB that the page never gets back. Do the whole pairing in a
/// worker of its own and close that worker afterward. The keys can't be moved out of it.
#[wasm_bindgen(js_name = codeKeys)]
pub fn code_keys(code: &str) -> Result<CodeKeys> {
    protocol::code_keys(code).map(CodeKeys).map_err(text)
}

#[wasm_bindgen]
pub struct Handshake(protocol::Handshake);

#[wasm_bindgen]
impl Handshake {
    #[wasm_bindgen(js_name = sessionStart)]
    pub fn session_start(me: &Identity, pc: &[u8]) -> Result<Handshake> {
        let started = protocol::session_start(&me.0, &key(pc)?);
        started.map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = sessionAnswer)]
    pub fn session_answer(me: &Identity) -> Result<Handshake> {
        protocol::session_answer(&me.0).map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = qrPairStart)]
    pub fn qr_pair_start(me: &Identity, invite: &Invite) -> Result<Handshake> {
        let started = protocol::qr_pair_start(&me.0, &invite.0);
        started.map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = qrPairAnswer)]
    pub fn qr_pair_answer(me: &Identity, invite: &Invite) -> Result<Handshake> {
        let answered = protocol::qr_pair_answer(&me.0, &invite.0);
        answered.map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = codePairStart)]
    pub fn code_pair_start(me: &Identity, keys: &CodeKeys) -> Result<Handshake> {
        let started = protocol::code_pair_start(&me.0, &keys.0);
        started.map(Self).map_err(text)
    }

    #[wasm_bindgen(js_name = codePairAnswer)]
    pub fn code_pair_answer(me: &Identity, keys: &CodeKeys) -> Result<Handshake> {
        let answered = protocol::code_pair_answer(&me.0, &keys.0);
        answered.map(Self).map_err(text)
    }

    pub fn write(&mut self, payload: &[u8]) -> Result<Vec<u8>> {
        self.0.write(payload).map_err(text)
    }

    pub fn read(&mut self, message: &[u8]) -> Result<Vec<u8>> {
        self.0.read(message).map_err(text)
    }

    pub fn done(&self) -> bool {
        self.0.done()
    }

    /// Uses up the handshake, whether or not it worked.
    pub fn finish(self) -> Result<Channel> {
        self.0.finish().map(Channel).map_err(text)
    }
}

#[wasm_bindgen]
pub struct Channel(protocol::Channel);

#[wasm_bindgen]
impl Channel {
    pub fn seal(&mut self, message: &[u8]) -> Result<Vec<u8>> {
        self.0.seal(message).map_err(text)
    }

    pub fn open(&mut self, sealed: &[u8]) -> Result<Vec<u8>> {
        self.0.open(sealed).map_err(text)
    }

    pub fn peer(&self) -> Vec<u8> {
        self.0.peer().into()
    }

    #[wasm_bindgen(js_name = fourDigits)]
    pub fn four_digits(&self) -> Option<String> {
        self.0.four_digits()
    }
}
