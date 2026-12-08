# Worm Zone Perkalian — LAN Multiplayer

This branch introduces the LAN room/server foundation while preserving the original single-player game.

## Locked match rules
- 2–5 human players in one room.
- Host runs the Node.js server on a Windows PC.
- Players connect from the same Wi-Fi/LAN.
- Each player has independent Stage 1–10 progress and quiz state.
- Player-vs-player collisions award a kill; the victim respawns and continues.
- The match records both the first Stage 10 finisher (Stage Champion) and the highest-score player at match end (Score Champion).
- Bots and all existing Worm Zone mechanics remain enabled.

## Run the LAN server (Windows)
1. Install Node.js LTS on the Host PC.
2. Open this repository folder in Terminal.
3. Run `npm install`.
4. Run `npm run start:lan`.
5. Allow Node.js through Windows Defender Firewall on Private networks.
6. Players open `http://HOST-LAN-IP:3000` on the same Wi-Fi.

Find the Host IP with `ipconfig` (IPv4 Address, e.g. 192.168.1.10).

## Architecture
- `index.html`: original Canvas game; multiplayer client integration is the next client-side phase.
- `server.js`: room creation/join, 5-player cap, host start, player state relay, kill/progress events and 20 Hz snapshots.
- Firebase Hosting (`web.app`) remains the public distribution endpoint.
- Firestore is reserved for final leaderboard submissions; it is not used for live movement or game ticks.

## Important implementation status
The server foundation is not yet a complete playable multiplayer release. The existing game client still needs the LAN lobby, Socket.IO client integration, remote-worm rendering, authoritative PvP collision/respawn hooks, independent per-player quiz/stage state, and Firestore leaderboard submission. Do not deploy this branch as a finished multiplayer build yet.

## Security and trust
The current LAN server is intended for a trusted private network prototype. Player state and kill reports are client-originated and must be made server-authoritative before exposing it to untrusted networks. Never put Firebase service-account credentials in browser code or this repository.
