import { spawn,                   } from 'node:child_process';
import { buildSanitizedHelperEnv } from '../hub/webrtc.js';

/**
 * Independent Python aiortc cloud-peer helper for Google Live Interactions WebRTC.
 * Strictly separated from the local browser preview helper:
 * - Connects directly to Google WebRTC cloud peer (no loopback-only aioice patch).
 * - Narrowly normalizes answer SDP candidate lines (missing foundation/component) with CRLF.
 * - Streams shared-memory screen frames at ~1 FPS on outbound video track.
 * - Sends a continuous synthetic silent PCM audio track (never captures microphone).
 * - Uses the "events" DataChannel with official event_type (and type fallback) for
 *   function_call / function_result / interaction.complete, flushing before graceful close.
 * - Reports actual outbound RTP video stats from pc.getStats() without frame bytes or secrets.
 */
export const DUPLEX_AIORTC_HELPER_SCRIPT = [
  'import asyncio, base64, collections, io, json, re, sys, time',
  'from fractions import Fraction',
  '',
  'def emit(obj):',
  '    sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\\n")',
  '    sys.stdout.flush()',
  '',
  'try:',
  '    from PIL import Image',
  '    from av import AudioFrame, VideoFrame',
  '    from aiortc import MediaStreamTrack, RTCConfiguration, RTCPeerConnection, RTCSessionDescription',
  'except Exception as import_exc:',
  '    emit({"event": "import_error", "error": f"{type(import_exc).__name__}: {str(import_exc)[:160]}"})',
  '    sys.exit(2)',
  '',
  'FOUNDATION_RE = re.compile(r"^[A-Za-z0-9+/]{1,32}$")',
  'IP_RE = re.compile(r"^[A-Za-z0-9.:_-]+$")',
  'CAND_TYPES = {"host", "srflx", "prflx", "relay"}',
  'MAX_VIDEO_EDGE = 1280',
  'MAX_DC_VIDEO_BYTES = 48 * 1024',
  '',
  'def safe_error(exc):',
  '    name = type(exc).__name__',
  '    msg = str(exc) or name',
  '    if any(tok in msg for tok in ("v=0", "a=candidate:", "a=fingerprint:", "a=ice-pwd:", "c=IN")):',
  '        return f"{name}: SDP parse error"',
  '    return f"{name}: {msg[:180]}"',
  '',
  'def normalize_answer_sdp(sdp):',
  '    out = []',
  '    cand_idx = 0',
  '    for raw_line in sdp.splitlines():',
  '        trimmed = raw_line.strip()',
  '        if not trimmed:',
  '            continue',
  '        if not trimmed.startswith("a=candidate:"):',
  '            out.append(trimmed)',
  '            continue',
  '        cand_idx += 1',
  '        after = trimmed[len("a=candidate:"):]',
  '        had_space = len(after) > 0 and after[0].isspace()',
  '        toks = after.strip().split()',
  '        if len(toks) < 6:',
  '            continue',
  '        if toks[0].lower() in ("udp", "tcp"):',
  '            toks = [f"f{cand_idx}", "1"] + toks',
  '        elif toks[1].lower() in ("udp", "tcp"):',
  '            if had_space or toks[0] in ("1", "2"):',
  '                if toks[0].isdigit() and 1 <= int(toks[0]) <= 256:',
  '                    toks = [f"f{cand_idx}"] + toks',
  '                else:',
  '                    toks = [f"f{cand_idx}", "1"] + toks',
  '            else:',
  '                toks.insert(1, "1")',
  '        if len(toks) < 8:',
  '            continue',
  '        fnd, comp, proto, prio, ip, port, typ_kw, cand_type = toks[:8]',
  '        if not (FOUNDATION_RE.match(fnd) and comp.isdigit() and 1 <= int(comp) <= 256):',
  '            continue',
  '        if proto.lower() not in ("udp", "tcp") or not prio.isdigit():',
  '            continue',
  '        if not (IP_RE.match(ip) and port.isdigit() and 0 <= int(port) <= 65535):',
  '            continue',
  '        if typ_kw.lower() != "typ" or cand_type.lower() not in CAND_TYPES:',
  '            continue',
  '        out.append("a=candidate:" + " ".join(toks))',
  '    return "\\r\\n".join(out) + "\\r\\n"',
  '',
  'class DuplexVideoTrack(MediaStreamTrack):',
  '    kind = "video"',
  '    def __init__(self, target_fps=1.0):',
  '        super().__init__()',
  '        self._interval = max(0.2, 1.0 / max(0.5, float(target_fps)))',
  '        self._latest_bytes = None',
  '        self._last_frame = None',
  '        self.last_size = (0, 0)',
  '        self._event = asyncio.Event()',
  '        self._urgent_event = asyncio.Event()',
  '        self._urgent = False',
  '        self._closed = False',
  '        self._start = time.monotonic()',
  '        self._last_sent = 0.0',
  '    def push_frame(self, raw_bytes, urgent=False):',
  '        self._latest_bytes = raw_bytes',
  '        self._event.set()',
  '        if urgent:',
  '            self._urgent = True',
  '            self._urgent_event.set()',
  '    def stop(self):',
  '        self._closed = True',
  '        self._event.set()',
  '        self._urgent_event.set()',
  '        super().stop()',
  '    async def recv(self):',
  '        if self._closed:',
  '            raise asyncio.CancelledError()',
  '        now = time.monotonic()',
  '        wait_s = self._interval - (now - self._last_sent)',
  '        if wait_s > 0 and self._last_sent > 0 and not self._urgent:',
  '            try:',
  '                await asyncio.wait_for(self._urgent_event.wait(), timeout=min(wait_s, self._interval))',
  '            except asyncio.TimeoutError:',
  '                pass',
  '        if self._closed:',
  '            raise asyncio.CancelledError()',
  '        self._urgent = False',
  '        self._urgent_event.clear()',
  '        if self._latest_bytes is None and self._last_frame is None:',
  '            try:',
  '                await asyncio.wait_for(self._event.wait(), timeout=0.5)',
  '            except asyncio.TimeoutError:',
  '                pass',
  '        self._event.clear()',
  '        raw = self._latest_bytes',
  '        self._latest_bytes = None',
  '        if raw is not None:',
  '            try:',
  '                img = Image.open(io.BytesIO(raw)).convert("RGB")',
  '                w, h = img.size',
  '                longest = max(w, h)',
  '                if longest > MAX_VIDEO_EDGE:',
  '                    scale = MAX_VIDEO_EDGE / float(longest)',
  '                    w = max(2, int(round(w * scale)))',
  '                    h = max(2, int(round(h * scale)))',
  '                if w % 2 == 1:',
  '                    w -= 1',
  '                if h % 2 == 1:',
  '                    h -= 1',
  '                if (w, h) != img.size and w > 0 and h > 0:',
  '                    img = img.resize((w, h), Image.Resampling.BILINEAR)',
  '                self.last_size = img.size',
  '                self._last_frame = VideoFrame.from_image(img)',
  '            except Exception:',
  '                pass',
  '        if self._last_frame is None:',
  '            img = Image.new("RGB", (320, 640), (0, 0, 0))',
  '            self.last_size = (320, 640)',
  '            self._last_frame = VideoFrame.from_image(img)',
  '        frame = self._last_frame',
  '        self._last_sent = time.monotonic()',
  '        frame.pts = int((self._last_sent - self._start) * 90000)',
  '        frame.time_base = Fraction(1, 90000)',
  '        return frame',
  '',
  'class SilentAudioTrack(MediaStreamTrack):',
  '    kind = "audio"',
  '    def __init__(self, sample_rate=48000, samples_per_frame=960):',
  '        super().__init__()',
  '        self._sample_rate = sample_rate',
  '        self._samples = samples_per_frame',
  '        self._frame_bytes = samples_per_frame * 2',
  '        self._pts = 0',
  '        self._start = time.monotonic()',
  '        self._closed = False',
  '        self._silence = bytes(self._frame_bytes)',
  '        self._pcm_queue = collections.deque()',
  '        self.synthetic_frames_sent = 0',
  '    def enqueue_pcm(self, raw_pcm):',
  '        if not raw_pcm:',
  '            return',
  '        for off in range(0, len(raw_pcm), self._frame_bytes):',
  '            chunk = raw_pcm[off:off + self._frame_bytes]',
  '            if len(chunk) < self._frame_bytes:',
  '                chunk = chunk + bytes(self._frame_bytes - len(chunk))',
  '            self._pcm_queue.append(chunk)',
  '    def stop(self):',
  '        self._closed = True',
  '        super().stop()',
  '    async def recv(self):',
  '        if self._closed:',
  '            raise asyncio.CancelledError()',
  '        target = self._start + (self._pts / self._sample_rate)',
  '        delay = target - time.monotonic()',
  '        if delay > 0:',
  '            await asyncio.sleep(delay)',
  '        frame = AudioFrame(format="s16", layout="mono", samples=self._samples)',
  '        frame.sample_rate = self._sample_rate',
  '        frame.pts = self._pts',
  '        frame.time_base = Fraction(1, self._sample_rate)',
  '        if self._pcm_queue:',
  '            buf = self._pcm_queue.popleft()',
  '            self.synthetic_frames_sent += 1',
  '        else:',
  '            buf = self._silence',
  '        frame.planes[0].update(buf)',
  '        self._pts += self._samples',
  '        return frame',
  '',
  'def parse_complete_args(raw_args):',
  '    if raw_args is None:',
  '        return {}',
  '    if isinstance(raw_args, dict):',
  '        return raw_args',
  '    if isinstance(raw_args, str):',
  '        stripped = raw_args.strip()',
  '        if not stripped:',
  '            return None',
  '        try:',
  '            parsed = json.loads(stripped)',
  '        except Exception:',
  '            return None',
  '        return parsed if isinstance(parsed, dict) else None',
  '    return None',
  '',
  'def is_function_call_obj(obj):',
  '    return isinstance(obj, dict) and (obj.get("event_type") == "function_call" or obj.get("type") == "function_call")',
  '',
  'def extract_function_calls(payload):',
  '    calls = []',
  '    if not isinstance(payload, dict):',
  '        return calls',
  '    candidates = []',
  '    if is_function_call_obj(payload):',
  '        candidates.append(payload)',
  '    for nested_key in ("delta", "content"):',
  '        nested = payload.get(nested_key)',
  '        if is_function_call_obj(nested):',
  '            candidates.append(nested)',
  '    for key in ("outputs", "tool_calls", "function_calls"):',
  '        arr = payload.get(key)',
  '        if isinstance(arr, list):',
  '            for item in arr:',
  '                if isinstance(item, dict) and (is_function_call_obj(item) or "name" in item):',
  '                    candidates.append(item)',
  '    for c in candidates:',
  '        raw_name = c.get("name")',
  '        if not isinstance(raw_name, str) or not raw_name.strip():',
  '            continue',
  '        raw_args = c.get("arguments") if "arguments" in c else c.get("args")',
  '        parsed_args = parse_complete_args(raw_args)',
  '        if parsed_args is None:',
  '            continue',
  '        call_id = c.get("call_id") or c.get("id") or f"call-{int(time.time() * 1000)}"',
  '        calls.append({"callId": str(call_id), "name": raw_name.strip(), "args": parsed_args})',
  '    return calls',
  '',
  'class ToolCallAssembler:',
  '    def __init__(self):',
  '        self.pending_steps = {}',
  '        self.emitted_call_ids = set()',
  '        self.event_counts = {}',
  '        self.step_types = {}',
  '        self.transcript_sources = {}',
  '        self.status_updates = []',
  '        self.duplicate_calls = 0',
  '        self.incomplete_calls = 0',
  '        self.function_calls_emitted = 0',
  '        self._fallback_seq = 0',
  '    def _inc(self, bucket, key):',
  '        k = str(key or "unknown")[:64]',
  '        bucket[k] = bucket.get(k, 0) + 1',
  '    def _try_accept(self, call_id, name, args, out_calls):',
  '        clean_name = str(name or "").strip()',
  '        if not clean_name or args is None or not isinstance(args, dict):',
  '            self.incomplete_calls += 1',
  '            return',
  '        clean_id = str(call_id or "").strip()',
  '        if not clean_id:',
  '            self._fallback_seq += 1',
  '            clean_id = f"call-{int(time.time() * 1000)}-{self._fallback_seq}"',
  '        if clean_id in self.emitted_call_ids:',
  '            self.duplicate_calls += 1',
  '            return',
  '        self.emitted_call_ids.add(clean_id)',
  '        self.function_calls_emitted += 1',
  '        out_calls.append({"callId": clean_id, "name": clean_name, "args": args})',
  '    def feed(self, payload):',
  '        out = {"calls": [], "terminal": None, "error": None, "status": None, "requires_reconnection": False}',
  '        if not isinstance(payload, dict):',
  '            return out',
  '        batch = payload.get("events") if isinstance(payload.get("events"), list) else [payload]',
  '        for ev in batch:',
  '            if not isinstance(ev, dict):',
  '                continue',
  '            ev_type = str(ev.get("event_type") or ev.get("type") or "")',
  '            self._inc(self.event_counts, ev_type or "unknown")',
  '            if ev_type == "output.transcript.start":',
  '                self._inc(self.transcript_sources, ev.get("source") or "unknown")',
  '            elif ev_type == "interaction.status_update":',
  '                st = str(ev.get("status") or "")',
  '                if st:',
  '                    out["status"] = st',
  '                    if len(self.status_updates) < 20:',
  '                        self.status_updates.append(st)',
  '            elif ev_type == "interaction.requires_reconnection":',
  '                out["requires_reconnection"] = True',
            '            elif ev_type == "session.started":',
  '                out["status"] = "session.started"',
  '                if len(self.status_updates) < 20:',
  '                    self.status_updates.append("session.started")',
  '                continue',
  '            elif ev_type == "response.event":',
  '                inner = ev.get("event")',
  '                if isinstance(inner, dict):',
  '                    inner_type = str(inner.get("type") or "")',
  '                    self._inc(self.step_types, inner_type or "empty")',
  '                    if inner_type == "response.output_item.done":',
  '                        item = inner.get("item")',
  '                        if isinstance(item, dict) and item.get("type") == "function_call":',
  '                            parsed_args = parse_complete_args(item.get("arguments"))',
  '                            self._try_accept(item.get("call_id") or item.get("id"), item.get("name"), parsed_args, out["calls"])',
  '                continue',
  '            elif ev_type == "step.start":',
  '                step = ev.get("step")',
  '                step_type = str(step.get("type") or "empty") if isinstance(step, dict) else "empty"',
  '                self._inc(self.step_types, step_type)',
  '                if isinstance(step, dict) and step_type == "function_call":',
  '                    step_key = ev.get("index", "__default__")',
  '                    raw_args = step.get("arguments") if "arguments" in step else step.get("args")',
  '                    self.pending_steps[step_key] = {',
  '                        "call_id": str(step.get("call_id") or step.get("id") or ""),',
  '                        "name": str(step.get("name") or ""),',
  '                        "initial_args": raw_args,',
  '                        "chunks": [],',
  '                    }',
  '                continue',
  '            elif ev_type == "step.delta":',
  '                step_key = ev.get("index", "__default__")',
  '                pending = self.pending_steps.get(step_key)',
  '                if pending is not None:',
  '                    delta = ev.get("delta")',
  '                    if isinstance(delta, dict):',
  '                        if not pending["call_id"] and (delta.get("call_id") or delta.get("id")):',
  '                            pending["call_id"] = str(delta.get("call_id") or delta.get("id"))',
  '                        if not pending["name"] and delta.get("name"):',
  '                            pending["name"] = str(delta.get("name"))',
  '                        if delta.get("type") == "arguments_delta" or "arguments" in delta or "args" in delta:',
  '                            frag = delta.get("arguments") if "arguments" in delta else delta.get("args")',
  '                            if isinstance(frag, str):',
  '                                pending["chunks"].append(frag)',
  '                            elif isinstance(frag, dict):',
  '                                pending["initial_args"] = frag',
  '                continue',
  '            elif ev_type == "step.stop":',
  '                step_key = ev.get("index", "__default__")',
  '                pending = self.pending_steps.pop(step_key, None)',
  '                if pending is not None:',
  '                    if pending["chunks"]:',
  '                        parsed = parse_complete_args("".join(pending["chunks"]))',
  '                    elif pending["initial_args"] is not None:',
  '                        parsed = parse_complete_args(pending["initial_args"])',
  '                    else:',
  '                        parsed = {}',
  '                    self._try_accept(pending["call_id"], pending["name"], parsed, out["calls"])',
  '                continue',
  '            for call in extract_function_calls(ev):',
  '                self._try_accept(call["callId"], call["name"], call["args"], out["calls"])',
  '            if ev_type in ("interaction.complete", "interaction.completed", "interaction.cancelled", "interaction.canceled"):',
  '                out["terminal"] = {"status": ev.get("status") or ("cancelled" if "cancel" in ev_type else "completed"), "reason": ev.get("reason") or ev_type}',
  '            elif ev_type in ("interaction.failed", "error"):',
  '                err = ev.get("error") or ev.get("message") or "Live Interactions error"',
  '                if isinstance(err, dict):',
  '                    err = err.get("message") or "Live Interactions error"',
  '                out["error"] = str(err)[:180]',
  '        return out',
  '    def summary(self):',
  '        return {',
  '            "eventCounts": dict(self.event_counts),',
  '            "stepTypes": dict(self.step_types),',
  '            "transcriptSources": dict(self.transcript_sources),',
  '            "statusUpdates": list(self.status_updates),',
  '            "duplicateCalls": self.duplicate_calls,',
  '            "incompleteCalls": self.incomplete_calls,',
  '            "functionCallsEmitted": self.function_calls_emitted,',
  '        }',
  '',
  'async def main():',
  '    loop = asyncio.get_running_loop()',
  '    pc = None',
  '    video_track = None',
  '    audio_track = None',
  '    events_dc = None',
  '    bound_dcs = {}',
  '    dc_open_emitted = False',
  '    dc_channels_opened = []',
  '    assembler = ToolCallAssembler()',
  '    stats_task = None',
  '    drain_tasks = []',
  '    remote_audio_frames = 0',
  '    synthetic_audio_frames_latched = 0',
  '    protocol = "google"',
  '    terminal_ack = asyncio.Event()',
  '    emit({"event": "ready"})',
  '',
  '    def get_open_dc():',
  '        if events_dc is not None and getattr(events_dc, "readyState", "") == "open":',
  '            return events_dc',
  '        for ch in bound_dcs.values():',
  '            if getattr(ch, "readyState", "") == "open":',
  '                return ch',
  '        return None',
  '',
  '    def emit_dc_summary():',
  '        s = assembler.summary()',
  '        s["dcChannels"] = list(dc_channels_opened)',
  '        s["remoteAudioFrames"] = remote_audio_frames',
  '        s["syntheticAudioFrames"] = max(synthetic_audio_frames_latched, audio_track.synthetic_frames_sent if audio_track is not None else 0)',
  '        emit({"event": "dc_summary", **s})',
  '',
  '    async def drain_remote_track(track):',
  '        nonlocal remote_audio_frames',
  '        try:',
  '            while True:',
  '                await track.recv()',
  '                if getattr(track, "kind", "") == "audio":',
  '                    remote_audio_frames += 1',
  '        except Exception:',
  '            pass',
  '',
  '    async def report_stats():',
  '        while pc is not None and pc.connectionState not in ("closed", "failed"):',
  '            await asyncio.sleep(1.0)',
  '            if pc is None:',
  '                break',
  '            try:',
  '                stats = await pc.getStats()',
  '                for s in stats.values():',
  '                    if getattr(s, "type", "") == "outbound-rtp" and getattr(s, "kind", getattr(s, "mediaType", "")) == "video":',
  '                        w, h = video_track.last_size if video_track is not None else (0, 0)',
  '                        emit({',
  '                            "event": "rtp_stats",',
  '                            "packetsSent": int(getattr(s, "packetsSent", 0) or 0),',
  '                            "bytesSent": int(getattr(s, "bytesSent", 0) or 0),',
  '                            "framesSent": int(getattr(s, "framesSent", 0) or 0),',
  '                            "framesEncoded": int(getattr(s, "framesEncoded", 0) or 0),',
  '                            "videoWidth": int(w),',
  '                            "videoHeight": int(h),',
  '                            "remoteAudioFrames": int(remote_audio_frames),',
  '                        })',
  '                        break',
  '            except Exception:',
  '                pass',
  '',
  '    async def shutdown_peer():',
  '        nonlocal pc, video_track, audio_track, events_dc, stats_task, dc_open_emitted, synthetic_audio_frames_latched',
  '        if audio_track is not None:',
  '            synthetic_audio_frames_latched = max(synthetic_audio_frames_latched, audio_track.synthetic_frames_sent)',
  '        if stats_task is not None:',
  '            stats_task.cancel()',
  '            stats_task = None',
  '        for dt in drain_tasks:',
  '            dt.cancel()',
  '        drain_tasks.clear()',
  '        if video_track is not None:',
  '            try: video_track.stop()',
  '            except Exception: pass',
  '            video_track = None',
  '        if audio_track is not None:',
  '            try: audio_track.stop()',
  '            except Exception: pass',
  '            audio_track = None',
  '        bound_dcs.clear()',
  '        events_dc = None',
  '        dc_open_emitted = False',
  '        if pc is not None:',
  '            try: await pc.close()',
  '            except Exception: pass',
  '            pc = None',
  '',
  '    def bind_dc(dc, origin="local"):',
  '        nonlocal events_dc, dc_open_emitted',
  '        key = id(dc)',
  '        if key in bound_dcs:',
  '            return',
  '        bound_dcs[key] = dc',
  '        if events_dc is None or getattr(events_dc, "readyState", "") != "open":',
  '            events_dc = dc',
  '        opened_this = False',
  '        def on_open_once():',
  '            nonlocal events_dc, dc_open_emitted, opened_this',
  '            if opened_this:',
  '                return',
  '            opened_this = True',
  '            if events_dc is None or getattr(events_dc, "readyState", "") != "open":',
  '                events_dc = dc',
  '            dc_channels_opened.append(f"{origin}:{dc.label}")',
  '            if not dc_open_emitted:',
  '                dc_open_emitted = True',
  '                emit({"event": "dc_open", "label": dc.label, "origin": origin})',
  '            else:',
  '                emit({"event": "dc_channel_open", "label": dc.label, "origin": origin, "openCount": len(dc_channels_opened)})',
  '        @dc.on("open")',
  '        def on_open():',
  '            on_open_once()',
  '        @dc.on("message")',
  '        def on_message(message):',
  '            try:',
  '                text = message.decode("utf-8") if isinstance(message, (bytes, bytearray)) else str(message)',
  '                payload = json.loads(text)',
  '            except Exception:',
  '                return',
  '            parsed = assembler.feed(payload)',
  '            for call in parsed["calls"]:',
  '                emit({"event": "function_call", **call})',
  '            if parsed["status"]:',
  '                emit({"event": "status_update", "status": parsed["status"]})',
  '            if parsed["requires_reconnection"]:',
  '                emit({"event": "requires_reconnection"})',
  '            if parsed["terminal"]:',
  '                terminal_ack.set()',
  '                emit_dc_summary()',
  '                emit({"event": "interaction_complete", "status": parsed["terminal"]["status"], "reason": parsed["terminal"]["reason"]})',
  '            elif parsed["error"]:',
  '                emit_dc_summary()',
  '                emit({"event": "error", "error": parsed["error"]})',
  '        @dc.on("close")',
  '        def on_close():',
  '            nonlocal events_dc',
  '            bound_dcs.pop(key, None)',
  '            fallback = get_open_dc()',
  '            if fallback is not None:',
  '                events_dc = fallback',
  '                return',
  '            events_dc = None',
  '            emit_dc_summary()',
  '            emit({"event": "dc_close", "label": dc.label})',
  '        if getattr(dc, "readyState", "") == "open":',
  '            on_open_once()',
  '',
  '    async def handle_line(raw):',
  '        nonlocal pc, video_track, audio_track, events_dc, stats_task, assembler, remote_audio_frames, protocol',
  '        if not raw:',
  '            return True',
  '        msg = json.loads(raw)',
  '        cmd = msg.get("cmd")',
  '        if cmd == "shutdown":',
  '            emit_dc_summary()',
  '            await shutdown_peer()',
  '            return False',
  '        if cmd == "init":',
  '            await shutdown_peer()',
  '            assembler = ToolCallAssembler()',
  '            dc_channels_opened.clear()',
  '            remote_audio_frames = 0',
  '            synthetic_audio_frames_latched = 0',
  '            protocol = str(msg.get("protocol") or "google")',
  '            dc_label = str(msg.get("dcLabel") or ("oai-events" if protocol == "openai" else "events"))',
  '            terminal_ack.clear()',
  '            target_fps = float(msg.get("targetFps", 1.0))',
  '            # Client initiates outbound ICE checks to public server candidates (prflx);',
  '            # skipping default public STUN avoids 5s gather timeouts on NAT/VPN interfaces.',
  '            pc = RTCPeerConnection(configuration=RTCConfiguration(iceServers=[]))',
  '            video_track = DuplexVideoTrack(target_fps=target_fps)',
  '            audio_track = SilentAudioTrack()',
  '            pc.addTrack(video_track)',
  '            pc.addTrack(audio_track)',
  '            dc = pc.createDataChannel("events", ordered=True) if dc_label == "events" else pc.createDataChannel(dc_label, ordered=True)',
  '            bind_dc(dc, origin="local")',
  '            @pc.on("datachannel")',
  '            def on_remote_dc(channel):',
  '                if channel.label in (dc_label, "events", "oai-events", ""):',
  '                    bind_dc(channel, origin="remote")',
  '            @pc.on("track")',
  '            def on_remote_track(track):',
  '                drain_tasks.append(asyncio.create_task(drain_remote_track(track)))',
  '            @pc.on("connectionstatechange")',
  '            async def on_state():',
  '                st = pc.connectionState if pc else "closed"',
  '                emit({"event": "peer_state", "state": st})',
  '                if st in ("failed", "closed"):',
  '                    emit_dc_summary()',
  '                    await shutdown_peer()',
  '            offer = await pc.createOffer()',
  '            await pc.setLocalDescription(offer)',
  '            deadline = time.monotonic() + 1.5',
  '            while pc.iceGatheringState != "complete" and time.monotonic() < deadline:',
  '                await asyncio.sleep(0.02)',
  '            emit({"event": "offer", "sdp": pc.localDescription.sdp, "type": pc.localDescription.type})',
  '            return True',
  '        if cmd == "answer" and pc is not None:',
  '            normalized_sdp = normalize_answer_sdp(msg["sdp"])',
  '            await pc.setRemoteDescription(RTCSessionDescription(sdp=normalized_sdp, type=msg.get("type", "answer")))',
  '            if stats_task is None:',
  '                stats_task = asyncio.create_task(report_stats())',
  '            emit({"event": "answer_applied"})',
  '            return True',
  '        if cmd == "frame" and video_track is not None:',
  '            video_track.push_frame(base64.b64decode(msg["bytesB64"]), urgent=bool(msg.get("urgent") or msg.get("immediate")))',
  '            return True',
  '        if cmd == "audio_pcm" and audio_track is not None:',
  '            audio_track.enqueue_pcm(base64.b64decode(msg["pcmB64"]))',
  '            return True',
  '        if cmd == "video_append":',
  '            active_dc = get_open_dc()',
  '            if active_dc is not None:',
  '                raw_jpeg = base64.b64decode(msg["bytesB64"])',
  '                if len(raw_jpeg) <= MAX_DC_VIDEO_BYTES:',
  '                    active_dc.send(json.dumps({',
  '                        "event_type": "input.video.append",',
  '                        "mime_type": msg.get("mimeType", "image/jpeg"),',
  '                        "data": msg["bytesB64"],',
  '                    }, separators=(",", ":")))',
  '            return True',
  '        if cmd == "input_text":',
  '            active_dc = get_open_dc()',
  '            text_val = str(msg.get("text") or "").strip()',
  '            if active_dc is not None and text_val:',
  '                if protocol == "openai":',
  '                    active_dc.send(json.dumps({',
  '                        "type": "session.instructions.append",',
  '                        "instructions": text_val,',
  '                    }, separators=(",", ":")))',
  '                else:',
  '                    active_dc.send(json.dumps({',
  '                        "event_type": "input",',
  '                        "content": [{"type": "text", "text": text_val}],',
  '                    }, separators=(",", ":")))',
  '            return True',
  '        if cmd == "function_result":',
  '            active_dc = get_open_dc()',
  '            if active_dc is not None:',
  '                if protocol == "openai":',
  '                    active_dc.send(json.dumps({',
  '                        "type": "response.item.create",',
  '                        "item": {',
  '                            "type": "function_call_output",',
  '                            "call_id": msg["callId"],',
  '                            "output": json.dumps(msg.get("result", {}), separators=(",", ":")),',
  '                        },',
  '                    }, separators=(",", ":")))',
  '                    active_dc.send(json.dumps({"type": "response.create"}, separators=(",", ":")))',
  '                else:',
  '                    active_dc.send(json.dumps({',
  '                        "event_type": "function_result",',
  '                        "call_id": msg["callId"],',
  '                        "name": msg.get("name", "mobile_act"),',
  '                        "is_error": bool(msg.get("isError", False)),',
  '                        "result": msg.get("result", {}),',
  '                    }, separators=(",", ":")))',
  '            return True',
  '        if cmd == "complete":',
  '            active_dc = get_open_dc()',
  '            if active_dc is not None and protocol != "openai":',
  '                try:',
  '                    active_dc.send(json.dumps({',
  '                        "event_type": "interaction.complete",',
  '                    }, separators=(",", ":")))',
  '                except Exception:',
  '                    pass',
  '                try:',
  '                    await asyncio.wait_for(terminal_ack.wait(), timeout=0.5)',
  '                except asyncio.TimeoutError:',
  '                    pass',
  '            emit_dc_summary()',
  '            emit({"event": "complete_flushed"})',
  '            await shutdown_peer()',
  '            return False',
  '        return True',
  '',
  '    while True:',
  '        line = await loop.run_in_executor(None, sys.stdin.readline)',
  '        if not line:',
  '            break',
  '        try:',
  '            keep = await handle_line(line.strip())',
  '            if not keep:',
  '                break',
  '        except Exception as exc:',
  '            emit({"event": "error", "error": safe_error(exc)})',
  '    await shutdown_peer()',
  '',
  'if __name__ == "__main__":',
  '    asyncio.run(main())',
].join('\n');

                                          
                     
                                                                                         
                         
                                                                                
                          
                                                      
                                                         
 

                                       
                     
                         
 

                              
                     
                         
                                                  
                     
 

/**
 * Keeps at most 1 pre-imported Python aiortc helper process in warm standby
 * (already imported aiortc/aioice/av/PIL and emitted "ready") using buildSanitizedHelperEnv().
 * Lazily warmed on demand, auto-replenished asynchronously after checkout, and cleanly torn down
 * on idle timeout or close()/dispose().
 */
export class DuplexWorkerPool {
                   pythonBin        ;
                   idleTimeoutMs        ;
                   readyTimeoutMs        ;
                   spawnOverride                                           ;
          standby                            = null;
          warmingProc                      = null;
          warmingPromise                          = null;
          replenishTimer                                       = null;
          disposed = false;
          totalSpawned = 0;
          totalAcquired = 0;

  constructor(options                          = {}) {
    this.pythonBin = options.pythonBin ?? process.env.MOBILE_USE_WEBRTC_PYTHON ?? 'python3';
    this.idleTimeoutMs = Math.max(50, options.idleTimeoutMs ?? 120_000);
    this.readyTimeoutMs = Math.max(100, options.readyTimeoutMs ?? 15_000);
    this.spawnOverride = options.spawnHelper;
  }

  hasWarmStandby()          {
    return Boolean(this.standby && !this.standby.proc.killed && this.standby.proc.exitCode === null);
  }

  getStats()                                                                                                            {
    return {
      hasStandby: this.hasWarmStandby(),
      warming: this.warmingPromise !== null,
      disposed: this.disposed,
      totalSpawned: this.totalSpawned,
      totalAcquired: this.totalAcquired,
    };
  }

  /**
   * Ensures at most 1 warm standby worker is ready. Concurrent calls coalesce.
   */
  async prewarm()                   {
    if (this.disposed) return false;
    if (this.hasWarmStandby()) return true;
    if (this.warmingPromise) return await this.warmingPromise;

    const env = buildSanitizedHelperEnv();
    let proc              ;
    try {
      proc = this.spawnOverride
        ? this.spawnOverride(env)
        : spawn(this.pythonBin, ['-c', DUPLEX_AIORTC_HELPER_SCRIPT], {
            env,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
      proc.unref?.();
    } catch {
      return false;
    }
    this.totalSpawned += 1;
    this.warmingProc = proc;

    const warmPromise = new Promise         ((resolve) => {
      let settled = false;
      let stdoutBuf = '';

      const cleanupWarmListeners = () => {
        clearTimeout(readyTimer);
        proc.stdout?.removeListener('data', onData);
        proc.removeListener('error', onError);
        proc.removeListener('exit', onExit);
      };

      const finish = (ok         , leftover = '') => {
        if (settled) return;
        settled = true;
        cleanupWarmListeners();
        if (this.warmingProc === proc) {
          this.warmingProc = null;
        }
        if (this.warmingPromise === warmPromise) {
          this.warmingPromise = null;
        }
        if (!ok || this.disposed || this.standby !== null) {
          this.terminateProc(proc);
          resolve(this.hasWarmStandby());
          return;
        }
        const onStandbyExit = () => {
          if (this.standby?.proc === proc) {
            this.clearStandby(false);
          }
        };
        const onStandbyError = () => {
          if (this.standby?.proc === proc) {
            this.clearStandby(true);
          }
        };
        proc.on('exit', onStandbyExit);
        proc.on('error', onStandbyError);
        const idleTimer = setTimeout(() => {
          if (this.standby?.proc === proc) {
            this.clearStandby(true);
          }
        }, this.idleTimeoutMs);
        idleTimer.unref?.();
        this.standby = {
          proc,
          leftoverStdout: leftover,
          idleTimer,
          detach: () => {
            clearTimeout(idleTimer);
            proc.removeListener('exit', onStandbyExit);
            proc.removeListener('error', onStandbyError);
          },
        };
        resolve(true);
      };

      const readyTimer = setTimeout(() => finish(false), this.readyTimeoutMs);
      readyTimer.unref?.();

      const onData = (chunk        ) => {
        stdoutBuf += chunk.toString('utf8');
        let nl = stdoutBuf.indexOf('\n');
        while (nl !== -1) {
          const line = stdoutBuf.slice(0, nl).trim();
          stdoutBuf = stdoutBuf.slice(nl + 1);
          if (line) {
            try {
              const parsed = JSON.parse(line)                      ;
              if (parsed.event === 'ready') {
                finish(true, stdoutBuf);
                return;
              }
              if (parsed.event === 'import_error' || parsed.event === 'error') {
                finish(false);
                return;
              }
            } catch {
              // Ignore non-JSON stdout noise
            }
          }
          nl = stdoutBuf.indexOf('\n');
        }
      };
      const onError = () => finish(false);
      const onExit = () => finish(false);

      proc.stdout?.on('data', onData);
      proc.on('error', onError);
      proc.on('exit', onExit);
    });

    this.warmingPromise = warmPromise;
    return await warmPromise;
  }

  /**
   * Checks out the warm standby worker immediately (~0ms) if available, and schedules
   * asynchronous replenishment of the next standby worker.
   */
  acquire()                              {
    if (this.disposed) return null;
    const entry = this.standby;
    if (!entry) return null;
    this.standby = null;
    entry.detach();
    if (entry.proc.killed || entry.proc.exitCode !== null) {
      this.scheduleReplenish();
      return null;
    }
    this.totalAcquired += 1;
    this.scheduleReplenish();
    return {
      proc: entry.proc,
      leftoverStdout: entry.leftoverStdout,
    };
  }

  scheduleReplenish()       {
    if (this.disposed || this.hasWarmStandby() || this.warmingPromise || this.replenishTimer) return;
    this.replenishTimer = setTimeout(() => {
      this.replenishTimer = null;
      if (!this.disposed) {
        void this.prewarm();
      }
    }, 0);
    this.replenishTimer.unref?.();
  }

  close()       {
    if (this.disposed) return;
    this.disposed = true;
    if (this.replenishTimer) {
      clearTimeout(this.replenishTimer);
      this.replenishTimer = null;
    }
    this.clearStandby(true);
    const warming = this.warmingProc;
    this.warmingProc = null;
    this.warmingPromise = null;
    if (warming) {
      this.terminateProc(warming);
    }
  }

  dispose()       {
    this.close();
  }

          clearStandby(terminate         )       {
    const entry = this.standby;
    this.standby = null;
    if (!entry) return;
    entry.detach();
    if (terminate) {
      this.terminateProc(entry.proc);
    }
  }

          terminateProc(proc              )       {
    try {
      if (proc.stdin && !proc.stdin.destroyed && proc.stdin.writable) {
        proc.stdin.write(`${JSON.stringify({ cmd: 'shutdown' })}\n`);
        proc.stdin.end();
      }
    } catch {
      // Ignore write error during teardown
    }
    try {
      if (!proc.killed) proc.kill('SIGTERM');
    } catch {
      // Ignore kill error
    }
  }
}
