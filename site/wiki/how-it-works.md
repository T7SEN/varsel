---
about: What happens when you tap a button.
related: riot license connection
---

# How Varsel works

Varsel on your PC reads your League client and does what you tap on your phone.

![diagram]()

## The three parts

### On your PC

League's client has a local connection that only programs on your PC can use. Varsel reads your lobby, the queue and champion select there, and sends League what you tapped. It doesn't change League's files or look into the game.

### In between

Your PC and your phone can be in different places, so their messages go through Varsel's server. They're encrypted from end to end: only your PC and your phone have the keys.

The server can see when they're connected and how much they send, but it can't read any of it.

### On your phone

After you tap a button, the app waits until League answers. That's why you see "Accepting" first and "Accepted" a moment later.

## What happens when you tap Accept

1. Your phone encrypts the tap and sends it.
2. The server passes it on to your PC.
3. Varsel checks that it's still about the same match, and tells League.
4. League answers, and your phone shows it.

A tap that arrives too late is thrown away, so it can't accept the next match by accident.

## What Varsel never does

- Accept, ban or pick by itself
- Ask for your Riot password
- Help you during a game
- Show names that League hides

## One limit

The phone app comes from Varsel's website, like every web app. If someone took over that website, they could hand out a changed app. [The privacy page](/privacy) says who can see what.

## Read the code

All of it is [on GitHub](https://github.com/T7SEN/varsel).
