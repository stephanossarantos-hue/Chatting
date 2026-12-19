# Huddle Chat

Chat app with Google login, a friends list, profile pictures, photo messages, and voice/video calls (with a camera on/off button).

## Run it
1. Install Node.js 18 or newer from https://nodejs.org
2. In this folder run: `npm install`
3. Run: `npm start` and open http://localhost:3000

You must add a Google client ID first (below), otherwise nobody can log in. Every account is a real Google account.

## Set up "Continue with Google" (required)
1. Go to https://console.cloud.google.com > APIs & Services > Credentials > Create credentials > OAuth client ID > Web application.
2. Under "Authorized JavaScript origins" add `http://localhost:3000` (and your real website address later).
3. Copy `.env.example` to `.env` and paste the client ID after `GOOGLE_CLIENT_ID=`.
4. Restart with `npm start`.
5. Tap Continue with Google: Google shows its "Choose an account" screen, and you pick the account you want. If your app is in "Testing" mode in Google Cloud, add your friends' Gmail addresses under OAuth consent screen > Test users (or click Publish app).

## Let friends use it
Friends need to reach your server, and browsers only allow camera/microphone on **https** or localhost.
Deploy the folder to a Node host (Render, Railway, Fly.io...) which gives you https automatically,
then add that address to Google's authorized origins.

## Calls
Calls use WebRTC (peer to peer) with this server for signaling. On strict networks (some mobile data / offices)
you may also need a TURN server: put it in `ICE_SERVERS` in `.env`.

## Files
- `server.js` accounts, friends, messages, call signaling (data is saved to `data.json`, photos to `uploads/`)
- `public/index.html` the whole app interface
