import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase, ref, get, set, update, remove, push,
  onValue, onChildAdded, onDisconnect
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

const MAX_PLAYERS = 5;
const MAX_GUESTS = MAX_PLAYERS - 1;
const RTC_CONFIG = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
};

let app;
let auth;
let db;

async function ensureFirebase() {
  if (!firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("ISI_") || !firebaseConfig.databaseURL || firebaseConfig.databaseURL.includes("ISI_")) {
    throw new Error("Lengkapi firebase-config.js dengan konfigurasi Web App dan Realtime Database.");
  }
  app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getDatabase(app);
  if (!auth.currentUser) await signInAnonymously(auth);
  return auth.currentUser;
}

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return Array.from({ length: 5 }, () => chars[Math.floor(Math.random() * chars.length)]).join("");
}

function makeId() {
  return crypto.randomUUID();
}

function cleanName(value) {
  return String(value || "Pemain").trim().replace(/[<>]/g, "").slice(0, 16) || "Pemain";
}

function candidateSummary(candidate) {
  const raw = candidate?.candidate || "";
  const type = raw.match(/\btyp\s+(host|srflx|prflx|relay)\b/i)?.[1] || "unknown";
  return { candidateType: type, protocol: candidate?.protocol || "unknown" };
}

function makePeerConnection(onStatus = () => {}, peerId = "peer") {
  const pc = new RTCPeerConnection(RTC_CONFIG);
  pc.onicegatheringstatechange = () => onStatus({
    type: "ice-gathering-state", peerId, state: pc.iceGatheringState
  });
  pc.oniceconnectionstatechange = () => onStatus({
    type: "ice-connection-state", peerId, state: pc.iceConnectionState
  });
  pc.onconnectionstatechange = () => onStatus({
    type: "connection-state", peerId, state: pc.connectionState
  });
  pc.onsignalingstatechange = () => onStatus({
    type: "signaling-state", peerId, state: pc.signalingState
  });
  pc.onicecandidateerror = (event) => onStatus({
    type: "ice-candidate-error",
    peerId,
    errorCode: event.errorCode,
    errorText: event.errorText,
    url: event.url
  });
  return pc;
}

function watchCandidates(candidateRef, pc, onStatus, peerId, source) {
  return onChildAdded(candidateRef, async (snapshot) => {
    const candidate = snapshot.val();
    if (!candidate) return;
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
      onStatus({ type: "ice-candidate-received", peerId, source, ...candidateSummary(candidate) });
    } catch (error) {
      onStatus({ type: "ice-candidate-add-error", peerId, source, message: error.message });
    }
  }, (error) => {
    onStatus({ type: "signaling-listener-error", peerId, source, message: error.message });
  });
}

/**
 * Host creates a room and accepts up to four browser peers.
 * Gameplay packets travel only through the returned WebRTC data channels.
 */
export async function createHostRoom({ name = "Host", onPeer = () => {}, onStatus = () => {} } = {}) {
  const user = await ensureFirebase();
  const hostId = makeId();
  const roomCode = makeRoomCode();
  const roomRef = ref(db, `rooms/${roomCode}`);

  const roomResult = await get(roomRef);
  if (roomResult.exists()) throw new Error("Kode ruang bentrok. Silakan coba lagi.");

  await set(roomRef, {
    hostId,
    hostUid: user.uid,
    hostName: cleanName(name),
    status: "lobby",
    createdAt: Date.now(),
    protocol: 1
  });

  // Jangan hapus ruang melalui onDisconnect: putus Firebase sementara dapat
  // menghapus seluruh room walaupun tab Host masih terbuka.
  const peers = new Map();
  const stoppingPeers = new Set();
  let closed = false;

  const stopPeer = async (peerId) => {
    const peer = peers.get(peerId);
    if (!peer || stoppingPeers.has(peerId)) return;
    stoppingPeers.add(peerId);
    peer.stopCandidateWatch?.();
    peer.stopOfferWatch?.();
    peer.channel?.close();
    peer.pc.close();
    peers.delete(peerId);
    await remove(ref(db, `rooms/${roomCode}/peers/${peerId}`)).catch(() => {});
    onStatus({ type: "peer-left", peerId, connected: peers.size });
    stoppingPeers.delete(peerId);
  };

  const stopIncoming = onChildAdded(ref(db, `rooms/${roomCode}/peers`), (snapshot) => {
    const peerId = snapshot.key;
    if (!peerId || peers.has(peerId) || closed) return;
    onStatus({ type: "peer-request-seen", peerId });
    const peerRef = ref(db, `rooms/${roomCode}/peers/${peerId}`);
    let handled = false;
    const stopOfferWatch = onValue(ref(db, `rooms/${roomCode}/peers/${peerId}/offer`), async (offerSnapshot) => {
      const offer = offerSnapshot.val();
      if (!offer || handled || closed) return;
      handled = true;
      onStatus({ type: "offer-received", peerId });

      if (peers.size >= MAX_GUESTS) {
        await update(peerRef, { rejected: "Room penuh." });
        return;
      }

      const pc = makePeerConnection(onStatus, peerId);
      const channel = pc.createDataChannel("worm-zone-game", { ordered: true });
      const peer = { pc, channel, stopCandidateWatch: null, stopOfferWatch };
      peers.set(peerId, peer);

      channel.onopen = () => {
        onStatus({ type: "peer-connected", peerId, connected: peers.size });
        onPeer({ peerId, channel });
      };
      channel.onclose = () => stopPeer(peerId);
      channel.onerror = () => onStatus({ type: "peer-channel-error", peerId });

      pc.onicecandidate = async (event) => {
        if (!event.candidate) {
          onStatus({ type: "ice-gathering-complete", peerId, side: "host" });
          return;
        }
        const candidate = event.candidate.toJSON();
        try {
          await push(ref(db, `rooms/${roomCode}/peers/${peerId}/hostCandidates`), candidate);
          onStatus({ type: "ice-candidate-sent", peerId, side: "host", ...candidateSummary(candidate) });
        } catch (error) {
          onStatus({ type: "ice-candidate-write-error", peerId, side: "host", message: error.message });
        }
      };

      try {
        await pc.setRemoteDescription(new RTCSessionDescription(offer));
        peer.stopCandidateWatch = watchCandidates(
          ref(db, `rooms/${roomCode}/peers/${peerId}/playerCandidates`),
          pc, onStatus, peerId, "playerCandidates"
        );
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await update(peerRef, {
          answer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
          playerName: cleanName((await get(peerRef)).val()?.playerName),
          joinedAt: Date.now()
        });
        onStatus({ type: "answer-sent", peerId });
      } catch (error) {
        onStatus({ type: "peer-error", peerId, message: error.message });
        await stopPeer(peerId);
      }
    }, (error) => {
      onStatus({ type: "signaling-listener-error", peerId, source: "offer", message: error.message });
    });
  }, (error) => {
    onStatus({ type: "signaling-listener-error", source: "peers", message: error.message });
  });

  onStatus({ type: "room-created", roomCode, maxPlayers: MAX_PLAYERS });
  return {
    roomCode,
    peers,
    broadcast(payload) {
      const packet = JSON.stringify(payload);
      for (const { channel } of peers.values()) {
        if (channel.readyState === "open") channel.send(packet);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      stopIncoming();
      await Promise.all([...peers.keys()].map(stopPeer));
      await remove(roomRef).catch(() => {});
      onStatus({ type: "room-closed" });
    }
  };
}

/** Guest joins a host room and receives the host-created data channel. */
export async function joinRoom({
  roomCode, name = "Pemain", onData = () => {}, onStatus = () => {}
} = {}) {
  await ensureFirebase();
  const code = String(roomCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
  if (code.length !== 5) throw new Error("Kode ruang harus terdiri dari 5 karakter.");

  const roomRef = ref(db, `rooms/${code}`);
  const roomSnapshot = await get(roomRef);
  const room = roomSnapshot.val();
  if (!room || room.status !== "lobby") throw new Error("Ruang tidak ditemukan atau pertandingan sudah dimulai.");

  const peerId = makeId();
  const peerRef = ref(db, `rooms/${code}/peers/${peerId}`);
  const pc = makePeerConnection(onStatus, peerId);
  let channel = null;
  let closed = false;
  let candidateWatch = null;
  let answerProcessing = false;

  pc.ondatachannel = (event) => {
    channel = event.channel;
    channel.onopen = () => onStatus({ type: "connected", roomCode: code, peerId });
    channel.onmessage = (message) => {
      try { onData(JSON.parse(message.data)); }
      catch (error) { onStatus({ type: "invalid-packet", message: error.message }); }
    };
    channel.onclose = () => onStatus({ type: "disconnected", roomCode: code, peerId });
    channel.onerror = () => onStatus({ type: "peer-channel-error", peerId });
  };

  pc.onicecandidate = async (event) => {
    if (!event.candidate) {
      onStatus({ type: "ice-gathering-complete", peerId, side: "guest" });
      return;
    }
    const candidate = event.candidate.toJSON();
    try {
      await push(ref(db, `rooms/${code}/peers/${peerId}/playerCandidates`), candidate);
      onStatus({ type: "ice-candidate-sent", peerId, side: "guest", ...candidateSummary(candidate) });
    } catch (error) {
      onStatus({ type: "ice-candidate-write-error", peerId, side: "guest", message: error.message });
    }
  };

  await set(peerRef, { playerName: cleanName(name), createdAt: Date.now() });
  await onDisconnect(peerRef).remove();

  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await update(peerRef, {
      offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp }
    });
    onStatus({ type: "offer-sent", roomCode: code, peerId });

    const answerWatch = onValue(ref(db, `rooms/${code}/peers/${peerId}/answer`), async (snapshot) => {
      const answer = snapshot.val();
      if (!answer || pc.currentRemoteDescription || answerProcessing || closed) return;
      answerProcessing = true;
      try {
        await pc.setRemoteDescription(new RTCSessionDescription(answer));
        onStatus({ type: "answer-received", roomCode: code, peerId });
        candidateWatch = watchCandidates(
          ref(db, `rooms/${code}/peers/${peerId}/hostCandidates`),
          pc, onStatus, peerId, "hostCandidates"
        );
      } catch (error) {
        onStatus({ type: "peer-error", peerId, message: error.message });
      }
    }, (error) => {
      onStatus({ type: "signaling-listener-error", peerId, source: "answer", message: error.message });
    });

    const rejectedWatch = onValue(ref(db, `rooms/${code}/peers/${peerId}/rejected`), (snapshot) => {
      if (snapshot.exists()) onStatus({ type: "rejected", message: snapshot.val() });
    });

    return {
      roomCode: code,
      peerId,
      hostName: room.hostName || "Host",
      get channel() { return channel; },
      send(payload) {
        if (!channel || channel.readyState !== "open") throw new Error("Koneksi ke Host belum siap.");
        channel.send(JSON.stringify(payload));
      },
      async close() {
        if (closed) return;
        closed = true;
        answerWatch();
        candidateWatch?.();
        rejectedWatch();
        channel?.close();
        pc.close();
        await remove(peerRef).catch(() => {});
        onStatus({ type: "disconnected", roomCode: code, peerId });
      }
    };
  } catch (error) {
    pc.close();
    await remove(peerRef).catch(() => {});
    throw error;
  }
}
