const socket = io();

const homeView = document.getElementById("homeView");
const meetingView = document.getElementById("meetingView");
const displayNameInput = document.getElementById("displayName");
const roomCodeInput = document.getElementById("roomCode");
const homeMessage = document.getElementById("homeMessage");
const videoGrid = document.getElementById("videoGrid");
const localVideo = document.getElementById("localVideo");
const localName = document.getElementById("localName");
const activeRoomCode = document.getElementById("activeRoomCode");
const participantCount = document.getElementById("participantCount");
const micBtn = document.getElementById("micBtn");
const micLabel = document.getElementById("micLabel");
const cameraBtn = document.getElementById("cameraBtn");
const cameraLabel = document.getElementById("cameraLabel");
const localMicStatus = document.getElementById("localMicStatus");
const toast = document.getElementById("toast");

let localStream = null;
let currentRoom = null;
let currentName = "Guest";
let micEnabled = true;
let cameraEnabled = true;
const peers = new Map();
const pendingCandidates = new Map();

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function setHomeMessage(message) {
  homeMessage.textContent = message || "";
}

function getName() {
  return displayNameInput.value.trim().slice(0, 24) || "Guest";
}

async function getMedia() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error("Camera and microphone need HTTPS (or localhost). Open this site on localhost or its HTTPS address.");
  }
  return navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true },
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }
  });
}

function waitForSocket() {
  if (socket.connected) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off("connect", onConnect);
      reject(new Error("Could not connect to the meeting server. Please refresh and try again."));
    }, 10000);
    function onConnect() {
      clearTimeout(timeout);
      resolve();
    }
    socket.once("connect", onConnect);
  });
}

async function startMeeting(action) {
  setHomeMessage("");
  const name = getName();
  const code = roomCodeInput.value.trim().toUpperCase();

  if (action === "join" && !/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    setHomeMessage("Enter a valid six-character meeting code.");
    return;
  }

  const createBtn = document.getElementById("createBtn");
  const joinBtn = document.getElementById("joinBtn");
  createBtn.disabled = joinBtn.disabled = true;
  createBtn.textContent = "Connecting…";

  try {
    localStream = await getMedia();
    await waitForSocket();
    currentName = name;

    const result = await new Promise(resolve => {
      if (action === "create") {
        socket.emit("create-room", { name }, resolve);
      } else {
        socket.emit("join-room", { code, name }, resolve);
      }
    });

    if (!result || !result.ok) {
      localStream.getTracks().forEach(track => track.stop());
      localStream = null;
      throw new Error(result?.error || "Could not enter the meeting.");
    }

    currentRoom = result.code;
    micEnabled = true;
    cameraEnabled = true;
    showMeeting();
    for (const peer of result.peers) {
      await makeOffer(peer.id, peer.name);
    }
  } catch (error) {
    if (localStream) {
      localStream.getTracks().forEach(track => track.stop());
      localStream = null;
    }
    setHomeMessage(error.message || "Something went wrong. Please try again.");
  } finally {
    createBtn.disabled = joinBtn.disabled = false;
    createBtn.innerHTML = "<span>＋</span> Create a new meeting";
  }
}

function showMeeting() {
  homeView.classList.add("hidden");
  meetingView.classList.remove("hidden");
  activeRoomCode.textContent = currentRoom;
  localName.textContent = `${currentName} (You)`;
  localVideo.srcObject = localStream;
  document.getElementById("localTile").classList.add("has-video");
  updateParticipantCount();
}

function createPeerConnection(peerId, name = "Participant") {
  if (peers.has(peerId)) return peers.get(peerId).pc;

  const pc = new RTCPeerConnection({
    iceServers: [
      { urls: "stun:stun.l.google.com:19302" },
      { urls: "stun:stun1.l.google.com:19302" }
    ]
  });

  const entry = { pc, name, tile: null, stream: new MediaStream() };
  peers.set(peerId, entry);

  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));

  pc.ontrack = event => {
    const remoteStream = event.streams && event.streams[0];
    if (remoteStream) {
      entry.stream = remoteStream;
    } else {
      entry.stream.addTrack(event.track);
    }
    ensurePeerTile(peerId);
    const video = entry.tile.querySelector("video");
    video.srcObject = entry.stream;
    entry.tile.classList.add("has-video");
  };

  pc.onicecandidate = event => {
    if (event.candidate) {
      socket.emit("signal", { to: peerId, data: { type: "candidate", candidate: event.candidate } });
    }
  };

  pc.onconnectionstatechange = () => {
    if (["failed", "closed"].includes(pc.connectionState)) removePeer(peerId);
    if (pc.connectionState === "disconnected") {
      showToast(`${entry.name} connection interrupted.`);
    }
  };

  ensurePeerTile(peerId);
  return pc;
}

function ensurePeerTile(peerId) {
  const entry = peers.get(peerId);
  if (!entry || entry.tile) return;

  const tile = document.createElement("article");
  tile.className = "video-tile";
  tile.id = `peer-${peerId}`;

  const video = document.createElement("video");
  video.autoplay = true;
  video.playsInline = true;

  const placeholder = document.createElement("div");
  placeholder.className = "video-placeholder";
  placeholder.textContent = entry.name;

  const footer = document.createElement("div");
  footer.className = "tile-footer";
  const name = document.createElement("span");
  name.textContent = entry.name;
  footer.appendChild(name);

  const mic = document.createElement("span");
  mic.className = "mic-status";
  mic.textContent = "♫";

  tile.append(video, placeholder, footer, mic);
  videoGrid.appendChild(tile);
  entry.tile = tile;
  updateParticipantCount();
}

function removePeer(peerId) {
  const entry = peers.get(peerId);
  if (!entry) return;
  try { entry.pc.close(); } catch (_) {}
  if (entry.tile) entry.tile.remove();
  peers.delete(peerId);
  pendingCandidates.delete(peerId);
  updateParticipantCount();
}

async function makeOffer(peerId, name) {
  const pc = createPeerConnection(peerId, name);
  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  socket.emit("signal", { to: peerId, data: { type: "offer", description: pc.localDescription } });
}

async function addQueuedCandidates(peerId, pc) {
  const queued = pendingCandidates.get(peerId) || [];
  pendingCandidates.delete(peerId);
  for (const candidate of queued) {
    try { await pc.addIceCandidate(candidate); } catch (error) {
      console.warn("Could not add ICE candidate:", error);
    }
  }
}

socket.on("peer-joined", ({ peerId, name }) => {
  if (!peers.has(peerId)) {
    createPeerConnection(peerId, name || "Participant");
  }
});

socket.on("peer-left", ({ peerId }) => {
  const name = peers.get(peerId)?.name || "A participant";
  removePeer(peerId);
  showToast(`${name} left the meeting.`);
});

socket.on("signal", async ({ from, data }) => {
  try {
    if (!currentRoom || !localStream) return;

    if (data.type === "offer") {
      const pc = createPeerConnection(from, peers.get(from)?.name || "Participant");
      await pc.setRemoteDescription(new RTCSessionDescription(data.description));
      await addQueuedCandidates(from, pc);
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      socket.emit("signal", { to: from, data: { type: "answer", description: pc.localDescription } });
    } else if (data.type === "answer") {
      const entry = peers.get(from);
      if (!entry) return;
      await entry.pc.setRemoteDescription(new RTCSessionDescription(data.description));
      await addQueuedCandidates(from, entry.pc);
    } else if (data.type === "candidate") {
      const entry = peers.get(from);
      if (!entry || !entry.pc.remoteDescription) {
        const queue = pendingCandidates.get(from) || [];
        queue.push(data.candidate);
        pendingCandidates.set(from, queue);
      } else {
        await entry.pc.addIceCandidate(new RTCIceCandidate(data.candidate));
      }
    }
  } catch (error) {
    console.error("Signalling error:", error);
    showToast("A participant connection could not be completed.");
  }
});

function updateParticipantCount() {
  const count = peers.size + 1;
  participantCount.textContent = `${count} ${count === 1 ? "person" : "people"} in this room`;
}

function updateControls() {
  micLabel.textContent = micEnabled ? "Mute" : "Unmute";
  micBtn.classList.toggle("off", !micEnabled);
  micBtn.setAttribute("aria-label", micEnabled ? "Mute microphone" : "Unmute microphone");
  localMicStatus.textContent = micEnabled ? "♫" : "×";
  localMicStatus.classList.toggle("muted", !micEnabled);
  localMicStatus.setAttribute("aria-label", micEnabled ? "Microphone on" : "Microphone muted");

  cameraLabel.textContent = cameraEnabled ? "Camera on" : "Camera off";
  cameraBtn.classList.toggle("off", !cameraEnabled);
  cameraBtn.setAttribute("aria-label", cameraEnabled ? "Turn camera off" : "Turn camera on");
  document.getElementById("localTile").classList.toggle("has-video", cameraEnabled);
}

micBtn.addEventListener("click", () => {
  if (!localStream) return;
  micEnabled = !micEnabled;
  localStream.getAudioTracks().forEach(track => { track.enabled = micEnabled; });
  updateControls();
});

cameraBtn.addEventListener("click", () => {
  if (!localStream) return;
  cameraEnabled = !cameraEnabled;
  localStream.getVideoTracks().forEach(track => { track.enabled = cameraEnabled; });
  updateControls();
});

document.getElementById("leaveBtn").addEventListener("click", leaveMeeting);

function leaveMeeting() {
  if (currentRoom) socket.emit("leave-room");
  for (const peerId of Array.from(peers.keys())) removePeer(peerId);
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  localVideo.srcObject = null;
  currentRoom = null;
  meetingView.classList.add("hidden");
  homeView.classList.remove("hidden");
  roomCodeInput.value = "";
  setHomeMessage("");
  updateParticipantCount();
}

document.getElementById("copyCodeBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(currentRoom);
    showToast("Meeting code copied!");
  } catch (_) {
    showToast(`Share this code: ${currentRoom}`);
  }
});

document.getElementById("createBtn").addEventListener("click", () => startMeeting("create"));
document.getElementById("joinBtn").addEventListener("click", () => startMeeting("join"));
roomCodeInput.addEventListener("input", () => {
  roomCodeInput.value = roomCodeInput.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g, "").slice(0, 6);
});
roomCodeInput.addEventListener("keydown", event => {
  if (event.key === "Enter") startMeeting("join");
});

window.addEventListener("beforeunload", () => {
  if (currentRoom) socket.emit("leave-room");
  if (localStream) localStream.getTracks().forEach(track => track.stop());
});

updateControls();