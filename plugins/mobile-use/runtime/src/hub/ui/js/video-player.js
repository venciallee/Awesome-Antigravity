// Plays the simulator's native H.264 straight onto a canvas.
// Packets: u32 length | u8 type | u64 ptsUs | payload. See video-hub.ts.
const PACKET_CONFIG = 1;
const PACKET_KEY = 2;
const PACKET_DELTA = 3;
const PACKET_ACTIVITY = 16;
const PACKET_HEADER_BYTES = 13;
/** Leaves room for the Hub to replace an encoder that sends nothing. */
const FIRST_FRAME_TIMEOUT_MS = 14000;
const MAX_VIDEO_RECONNECTS = 3;
/** After this long a stream counts as healthy, so earlier interruptions are forgotten. */
const STABLE_STREAM_MS = 20000;

let nativeVideo = null;

function canPlayNativeVideo() {
  return typeof VideoDecoder === 'function' && typeof AbortController === 'function'
    && explicitUrlTransport !== 'mjpeg' && devicePlatform() === 'ios';
}

/** Splits a byte stream into packets without copying the payloads twice. */
function createPacketReader(onPacket) {
  let pending = new Uint8Array(0);
  return (chunk) => {
    if (pending.length) {
      const joined = new Uint8Array(pending.length + chunk.length);
      joined.set(pending);
      joined.set(chunk, pending.length);
      pending = joined;
    } else {
      pending = chunk;
    }
    let offset = 0;
    while (pending.length - offset >= PACKET_HEADER_BYTES) {
      const view = new DataView(pending.buffer, pending.byteOffset + offset);
      const total = view.getUint32(0) + 4;
      if (pending.length - offset < total) break;
      onPacket({
        type: view.getUint8(4),
        timestamp: Number(view.getBigUint64(5)),
        data: pending.subarray(offset + PACKET_HEADER_BYTES, offset + total),
      });
      offset += total;
    }
    pending = pending.subarray(offset);
  };
}

/** Draws at the size on screen, so text stays sharp however small the frame is. */
function createFramePainter(canvas) {
  const context = canvas.getContext('2d', { alpha: false });
  let frame = null;
  let sideways = false;
  const paint = () => {
    if (!frame) return;
    const { width, height } = canvas;
    context.imageSmoothingQuality = 'high';
    if (!sideways) return void context.drawImage(frame, 0, 0, width, height);
    // The inner screen of a foldable is mounted on its side. Turn it clockwise.
    context.setTransform(0, 1, -1, 0, width, 0);
    context.drawImage(frame, 0, 0, height, width);
    context.resetTransform();
  };
  const fit = () => {
    const box = canvas.getBoundingClientRect();
    const scale = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(box.width * scale));
    const height = Math.max(1, Math.round(box.height * scale));
    if (canvas.width === width && canvas.height === height) return;
    canvas.width = width;
    canvas.height = height;
    paint();
  };
  const observer = new ResizeObserver(fit);
  observer.observe(canvas);
  return {
    /** size: the upright picture. The coded one can lie on its side. */
    show(next, size) {
      const isFirst = !frame;
      frame?.close();
      frame = next;
      sideways = (size.width > size.height) !== (next.displayWidth > next.displayHeight);
      canvas.dataset.posture = size.width >= size.height ? 'unfolded' : 'folded';
      // The observer reports only after the next layout. A first frame must not wait for it.
      if (isFirst) fit();
      paint();
    },
    dispose() {
      observer.disconnect();
      frame?.close();
      frame = null;
    },
  };
}

function videoConfig(data) {
  const view = new DataView(data.buffer, data.byteOffset);
  const description = data.slice(4);
  const codec = 'avc1.' + [1, 2, 3].map((i) => description[i].toString(16).padStart(2, '0')).join('');
  return {
    width: view.getUint16(0),
    height: view.getUint16(2),
    decoder: { codec, description, optimizeForLatency: true },
  };
}

/** True while the current device already plays, so nothing needs to start again. */
function isPlayingNativeVideo() {
  return Boolean(nativeVideo) && nativeVideo.deviceId === activeDevice && !document.hidden;
}

function stopNativeVideo() {
  nativeVideo?.stop();
  nativeVideo = null;
}

/** Shows native video. Calls onUnavailable once when this device or browser cannot play it. */
function startNativeVideo(onUnavailable) {
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', t().livePreview);
  const loader = createScreenLoader();
  phoneScreen.replaceChildren(canvas, loader);

  const deviceId = activeDevice;
  const abort = new AbortController();
  const painter = createFramePainter(canvas);
  let decoder = null;
  let size = { width: 0, height: 0 };
  let stopped = false;
  let shown = false;
  let reconnects = 0;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(firstFrameTimer);
    abort.abort();
    if (decoder && decoder.state !== 'closed') decoder.close();
    painter.dispose();
    agentPresence.setLive(false);
  };
  const giveUp = (reason) => {
    if (stopped) return;
    console.warn('[mobile-use] native video unavailable:', reason);
    stop();
    nativeVideo = null;
    onUnavailable();
    void leaveIfGone(deviceId);
  };
  const firstFrameTimer = setTimeout(() => { if (!shown) giveUp('no first frame'); }, FIRST_FRAME_TIMEOUT_MS);

  const show = (frame, pictureSize) => {
    if (stopped) return frame.close();
    painter.show(frame, pictureSize);
    if (shown) return;
    shown = true;
    canvas.classList.add('loaded');
    loader.classList.add('hidden');
    updateWebRtcStatusUi('native', '');
  };
  const configure = (data) => {
    const config = videoConfig(data);
    size = { width: config.width, height: config.height };
    adaptFrameToDevice(size.width, size.height);
    if (decoder && decoder.state !== 'closed') decoder.close();
    const pictureSize = size;
    decoder = new VideoDecoder({ output: (frame) => show(frame, pictureSize), error: (error) => giveUp(error.message) });
    decoder.configure(config.decoder);
  };
  const receive = ({ type, timestamp, data }) => {
    if (stopped) return;
    if (type === PACKET_CONFIG) configure(data);
    else if (type === PACKET_ACTIVITY) agentPresence.receive(JSON.parse(new TextDecoder().decode(data)));
    else if ((type === PACKET_KEY || type === PACKET_DELTA) && decoder?.state === 'configured') {
      decoder.decode(new EncodedVideoChunk({ type: type === PACKET_KEY ? 'key' : 'delta', timestamp, data }));
    }
  };

  const connect = async () => {
    const url = `/api/stream/h264?platform=${devicePlatform()}&device=${encodeURIComponent(activeDevice)}`;
    const response = await hubFetch(url, { signal: abort.signal });
    if (!response.ok || !response.body) return giveUp(`HTTP ${response.status}`);
    agentPresence.setLive(true);
    const read = createPacketReader(receive);
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done || stopped) return undefined;
        read(value);
      }
    } finally {
      // Already closed after a normal end. After an error this frees the connection.
      reader.cancel().catch(() => {});
    }
  };
  const run = async () => {
    while (!stopped) {
      const startedAt = performance.now();
      try {
        await connect();
      } catch (error) {
        if (!stopped) console.warn('[mobile-use] video stream interrupted:', error.message);
      }
      if (stopped) return;
      reconnects = performance.now() - startedAt > STABLE_STREAM_MS ? 1 : reconnects + 1;
      if (reconnects > MAX_VIDEO_RECONNECTS) return giveUp('stream keeps closing');
      await new Promise((resolve) => setTimeout(resolve, 300 * reconnects));
    }
  };

  bindPreviewInteractions(canvas, () => size, null);
  nativeVideo = { stop, deviceId };
  void run();
}
