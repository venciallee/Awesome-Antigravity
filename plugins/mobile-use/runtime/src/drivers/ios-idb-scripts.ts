export const IDB_BRIDGE_PY = `
import asyncio, inspect, json, logging, sys
from idb.common.types import TCPAddress, HIDButtonType
from idb.grpc.client import Client

try:
    from idb.common.types import HIDPress, HIDTouch, HIDDirection, Point
    HAS_HID_TOUCH = True
except Exception:
    HAS_HID_TOUCH = False

logging.disable(logging.CRITICAL)

def lost_contact(exc):
    # idb wraps the transport error. A refused connection means that nothing was sent.
    cause = exc.__context__
    if isinstance(cause, (ConnectionRefusedError, FileNotFoundError)):
        return False
    return isinstance(cause, OSError) or type(cause).__name__ in ("StreamTerminatedError", "ProtocolError")

async def main():
    host, port = sys.argv[1], int(sys.argv[2])
    logger = logging.getLogger("idb-bridge")
    # From here on, a delay is the companion's.
    print(json.dumps({"connecting": True}), flush=True)
    async with Client.build(address=TCPAddress(host=host, port=port), logger=logger) as client:
        sys.stdout.write(json.dumps({"ready": True, "hidTouch": HAS_HID_TOUCH}) + "\\n")
        sys.stdout.flush()
        # Prime the simulator HID connection without pressing any key or touching the screen.
        try:
            from idb.common.types import HIDDelay
            await asyncio.wait_for(client.send_events([HIDDelay(duration=0.001)]), timeout=1.0)
        except Exception:
            pass
        loop = asyncio.get_running_loop()
        touch_queue = None
        touch_task = None
        last_xy = (0, 0)

        async def run_touch_stream(q):
            async def gen():
                while True:
                    try:
                        ev = await asyncio.wait_for(q.get(), timeout=3.0)
                    except asyncio.TimeoutError:
                        yield HIDPress(
                            action=HIDTouch(point=Point(x=last_xy[0], y=last_xy[1])),
                            direction=HIDDirection.UP,
                        )
                        break
                    if ev is None:
                        break
                    yield ev
            try:
                await client.hid(gen())
            except Exception:
                pass

        async def finish_touch(send_up=False):
            nonlocal touch_queue, touch_task
            if touch_queue is not None:
                if send_up and HAS_HID_TOUCH:
                    touch_queue.put_nowait(
                        HIDPress(
                            action=HIDTouch(point=Point(x=last_xy[0], y=last_xy[1])),
                            direction=HIDDirection.UP,
                        )
                    )
                touch_queue.put_nowait(None)
            if touch_task is not None:
                try:
                    await touch_task
                except Exception:
                    pass
            touch_queue = None
            touch_task = None

        async def preview(rid):
            try:
                import base64
                from idb.common.types import ScreenshotFormat, ScreenshotOptions
                image = await client.screenshot(ScreenshotOptions(
                    format=ScreenshotFormat.JPEG, scale_factor=0.5, compression_quality=0.45))
                print(json.dumps({"id": rid, "ok": True, "data": base64.b64encode(image).decode("ascii")}), flush=True)
            except Exception as exc:
                print(json.dumps({"id": rid, "ok": False, "error": str(exc)}), flush=True)

        async def fetch_ui_tree(rid, nested=False):
            try:
                sig = inspect.signature(client.accessibility_info)
                if "options" in sig.parameters:
                    from idb.common.types import AccessibilityInfoOptions
                    info = await client.accessibility_info(
                        target=None,
                        options=AccessibilityInfoOptions(nested=bool(nested)),
                    )
                else:
                    info = await client.accessibility_info(point=None, nested=bool(nested))
                raw = getattr(info, "json", "") or ""
                data = json.loads(raw) if raw.strip() else []
                sys.stdout.write(json.dumps({"id": rid, "ok": True, "data": data}) + "\\n")
                sys.stdout.flush()
            except Exception as exc:
                sys.stdout.write(json.dumps({"id": rid, "ok": False, "error": str(exc)}) + "\\n")
                sys.stdout.flush()

        preview_task = None
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                await finish_touch(send_up=True)
                break
            req = json.loads(line)
            rid = req.get("id")
            try:
                op = req.get("op")
                if op == "touch" and HAS_HID_TOUCH:
                    phase = req.get("phase")
                    x, y = int(req["x"]), int(req["y"])
                    last_xy = (x, y)
                    if phase == "down":
                        await finish_touch(send_up=True)
                        touch_queue = asyncio.Queue()
                        touch_queue.put_nowait(
                            HIDPress(action=HIDTouch(point=Point(x=x, y=y)), direction=HIDDirection.DOWN)
                        )
                        touch_task = asyncio.create_task(run_touch_stream(touch_queue))
                    elif phase == "move":
                        if touch_queue is not None:
                            touch_queue.put_nowait(
                                HIDPress(action=HIDTouch(point=Point(x=x, y=y)), direction=HIDDirection.DOWN)
                            )
                    elif phase in ("up", "cancel"):
                        await finish_touch(send_up=True)
                elif op == "tap":
                    await finish_touch(send_up=True)
                    await client.tap(int(req["x"]), int(req["y"]), duration=req.get("duration"))
                elif op == "swipe":
                    await finish_touch(send_up=True)
                    await client.swipe(
                        p_start=(int(req["x1"]), int(req["y1"])),
                        p_end=(int(req["x2"]), int(req["y2"])),
                        duration=req.get("duration"),
                    )
                elif op == "button":
                    await finish_touch(send_up=True)
                    await client.button(HIDButtonType[req["button"]])
                elif op == "key":
                    await finish_touch(send_up=True)
                    await client.key(int(req["code"]))
                elif op == "text":
                    await finish_touch(send_up=True)
                    await client.text(str(req["text"]))
                elif op == "preview":
                    if preview_task and not preview_task.done():
                        raise ValueError("Preview already in progress")
                    preview_task = asyncio.create_task(preview(rid))
                    continue
                elif op == "ui_tree":
                    asyncio.create_task(fetch_ui_tree(rid, req.get("nested", False)))
                    continue
                elif op == "describe":
                    desc = await client.describe()
                    sd = getattr(desc, "screen_dimensions", None)
                    w = int(getattr(sd, "width_points", 0) or 0)
                    h = int(getattr(sd, "height_points", 0) or 0)
                    if (w <= 0 or h <= 0) and sd is not None:
                        density = float(getattr(sd, "density", 1) or 1)
                        w = int(round((getattr(sd, "width", 0) or 0) / density))
                        h = int(round((getattr(sd, "height", 0) or 0) / density))
                    if rid is not None:
                        sys.stdout.write(json.dumps({"id": rid, "ok": True, "data": {"width": w, "height": h}}) + "\\n")
                        sys.stdout.flush()
                    continue
                else:
                    raise ValueError(f"Unsupported op: {op}")
                if rid is not None:
                    sys.stdout.write(json.dumps({"id": rid, "ok": True}) + "\\n")
                    sys.stdout.flush()
            except Exception as exc:
                if rid is not None:
                    sys.stdout.write(json.dumps({"id": rid, "ok": False, "error": str(exc), "uncertain": lost_contact(exc)}) + "\\n")
                    sys.stdout.flush()

asyncio.run(main())
`;

export const IDB_MJPEG_STREAM_PY = `
import asyncio, inspect, logging, sys
from idb.common.types import TCPAddress
from idb.grpc.client import Client

logging.disable(logging.CRITICAL)

async def main():
    host, port, fps = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    logger = logging.getLogger("idb-stream")
    fmt = "mjpeg"
    for mod in ("idb.common.types", "idb.common.video"):
        try:
            m = __import__(mod, fromlist=["VideoFormat"])
            if hasattr(m, "VideoFormat"):
                fmt = m.VideoFormat.MJPEG
                break
        except Exception:
            pass
    async with Client.build(address=TCPAddress(host=host, port=port), logger=logger) as client:
        sig = inspect.signature(client.stream_video)
        kwargs = {}
        if "output_file" in sig.parameters:
            kwargs["output_file"] = None
        if "fps" in sig.parameters:
            kwargs["fps"] = fps
        if "format" in sig.parameters:
            kwargs["format"] = fmt
        if "compression_quality" in sig.parameters:
            kwargs["compression_quality"] = 0.38
        if "scale_factor" in sig.parameters:
            kwargs["scale_factor"] = 0.5
        async for chunk in client.stream_video(**kwargs):
            if chunk:
                sys.stdout.buffer.write(chunk)
                sys.stdout.buffer.flush()

asyncio.run(main())
`;
