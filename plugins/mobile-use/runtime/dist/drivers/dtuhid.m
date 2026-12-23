// Simulator-only digitizer client. Protocol reference: idb, FBSimulatorControl/HID/
// DTUHIDModels.swift, SimulatorDigitizerHIDTransport.swift and SimulatorHIDTypes.swift.
// Resolve private interfaces at runtime. Never announce readiness without a reply.
#import <IOKit/IOCFSerialize.h>
#import <xpc/xpc.h>
#include <poll.h>
#include <unistd.h>
#include <math.h>
#import "simpanels.h"

@protocol SimulatorService
- (mach_port_t)lookup:(NSString *)service error:(NSError **)error;
@end

static const char *touchService = "com.apple.coredevice.feature.remote.hid.digitizer";
static const char *hingeService = "com.apple.coredevice.feature.remote.hid.vendordefined";

// Match idb's SimulatorHIDTransportSelection. The selected Xcode and the
// installed CoreSimulator can change independently.
static id loadedCoreSimulatorVersion(void) {
    if (!dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
                RTLD_NOW | RTLD_GLOBAL)) return nil;
    Class device = NSClassFromString(@"SimDevice");
    if (!device) return nil;
    return [NSBundle bundleForClass:device].infoDictionary[@"CFBundleVersion"];
}

static const char *versionError(id value) {
    if (![value isKindOfClass:NSString.class]) return "unknown";
    NSString *version = value;
    NSRange match = [version rangeOfString:@"^[0-9]+([.][0-9]+)*$" options:NSRegularExpressionSearch];
    if (!version.length || match.length != version.length) return "unknown";
    return [version compare:@"1155.4" options:NSNumericSearch] == NSOrderedAscending ? "unsupported" : NULL;
}

static xpc_connection_t connectDevice(NSString *developer, NSUUID *udid, const char *service) {
    if (!udid) return nil;
    xpc_endpoint_t (*endpoint)(mach_port_t, int, int) =
        dlsym(RTLD_DEFAULT, "xpc_endpoint_create_mach_port_4sim");
    void (*enable)(xpc_connection_t) = dlsym(RTLD_DEFAULT, "xpc_connection_enable_sim2host_4sim");
    if (!endpoint || !enable) return nil;
    Class<SimulatorPanel> cls = (Class<SimulatorPanel>)NSClassFromString(@"SimServiceContext");
    id<SimulatorPanel> context = [cls sharedServiceContextForDeveloperDir:developer error:NULL];
    id<SimulatorPanel> set = [context defaultDeviceSetWithError:NULL];
    for (id<SimulatorPanel> device in set.availableDevices) {
        if (![device.UDID isEqual:udid]) continue;
        mach_port_t port = [(id<SimulatorService>)device lookup:@(service) error:NULL];
        if (!port) return nil;
        xpc_endpoint_t ep = endpoint(port, 0, 0);
        if (!ep) return nil;
        xpc_connection_t c = xpc_connection_create_from_endpoint(ep);
        if (!c) return nil;
        enable(c);
        xpc_connection_set_event_handler(c, ^(xpc_object_t event) {
            // An interrupted contact must never resume on a replacement connection.
            if (xpc_get_type(event) == XPC_TYPE_ERROR) _exit(2);
        });
        xpc_connection_resume(c);
        return c;
    }
    return nil;
}

static xpc_object_t messageTo(const char *service, const char *type, xpc_object_t payload, bool barrier) {
    xpc_object_t m = xpc_dictionary_create_empty();
    xpc_dictionary_set_string(m, "featureIdentifier", service);
    xpc_dictionary_set_string(m, "messageType", type);
    xpc_dictionary_set_bool(m, "isBarrier", barrier);
    xpc_dictionary_set_value(m, "payload", payload);
    return m;
}

static xpc_object_t message(const char *type, xpc_object_t payload, bool barrier) {
    return messageTo(touchService, type, payload, barrier);
}

static bool probeService(xpc_connection_t c, const char *service, int timeoutMs) {
    xpc_object_t key = xpc_dictionary_create_empty();
    xpc_dictionary_set_uint64(key, "usageCode", 0); // No key pressed
    xpc_dictionary_set_uint64(key, "state", 2);
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    xpc_connection_send_message_with_reply(c, messageTo(service, "IndigoKeyboardButtonEvent", key, true),
        dispatch_get_global_queue(0, 0), ^(xpc_object_t reply) {
            if (xpc_get_type(reply) == XPC_TYPE_DICTIONARY) dispatch_semaphore_signal(sem);
        });
    return dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, timeoutMs * NSEC_PER_MSEC)) == 0;
}

static bool probe(xpc_connection_t c, int timeoutMs) { return probeService(c, touchService, timeoutMs); }

// Touches name the screen they are for. The outer screen of a foldable is the main one.
enum Target { MainScreen = 0, InnerScreen = 3 };
static NSArray<Panel *> *panels;
static Panel *touched;
static bool sideways;

// A gesture stays on the panel where it began, even if the device folds under it.
static void aim(void) {
    if (panels.count < 2) return;
    touched = litPanel(panels, touched);
    sideways = isSideways(panels, touched);
}

enum Phase { Start, Move, End };
enum Edge { EdgeNone = 0, EdgeBottom = 3, EdgeRight = 4 };
static void contact(xpc_connection_t c, enum Phase phase, double x, double y, bool bottom) {
    xpc_object_t point = xpc_dictionary_create_empty();
    // Points arrive in the upright picture. A sideways panel wants its own coordinates.
    xpc_dictionary_set_double(point, "x", sideways ? y : x);
    xpc_dictionary_set_double(point, "y", sideways ? 1 - x : y);
    xpc_object_t payload = xpc_dictionary_create_empty();
    xpc_dictionary_set_value(payload, "pointOne", point);
    xpc_dictionary_set_uint64(payload, "eventType", phase);
    xpc_dictionary_set_uint64(payload, "edge", !bottom ? EdgeNone : sideways ? EdgeRight : EdgeBottom);
    xpc_dictionary_set_uint64(payload, "target", sideways ? InnerScreen : MainScreen);
    xpc_connection_send_message(c, message("IndigoDigitizerEvent", payload, false));
}

// The hinge of a foldable. CoreMotion in the simulator reads the angle from this vendor event.
// Its virtual sensor appears only after the first message, and an event sent too early is lost.
static const useconds_t HingeSensorDelay = 450000;
// A busy simulator may need longer. The same angle again changes nothing, so it is safe to repeat.
static const int64_t HingeRepeatsMs[] = { 500, 1500 };
static const double OpenAngle = 180;
static xpc_connection_t hinge;
static uint64_t hingeReadyAt;
static _Atomic uint64_t hingeMove;

static uint64_t now(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000; }

static bool connectHinge(NSString *developer, NSUUID *udid) {
    hinge = connectDevice(developer, udid, hingeService);
    // Optional. It must not use up the time the caller allows for touch input to get ready.
    if (!hinge || !probeService(hinge, hingeService, 1000)) return false;
    hingeReadyAt = now() + HingeSensorDelay;
    return true;
}

static bool setHinge(double fraction) {
    if (!hinge) return false;
    uint64_t time = now();
    if (time < hingeReadyAt) usleep((useconds_t)(hingeReadyAt - time));
    NSDictionary *event = @{
        @"provider": @"mobile-use", @"source": @"hinge-slider-control", @"type": @"range", @"value": @(fraction * OpenAngle),
    };
    NSData *data = CFBridgingRelease(IOCFSerialize((__bridge CFTypeRef)event, kIOCFSerializeToBinary));
    if (!data) return false;
    xpc_object_t payload = xpc_dictionary_create_empty();
    xpc_dictionary_set_uint64(payload, "usagePage", 0xff61);
    xpc_dictionary_set_uint64(payload, "usage", 0x5b);
    xpc_dictionary_set_uint64(payload, "version", 0);
    xpc_dictionary_set_data(payload, "data", data.bytes, data.length);
    xpc_connection_send_message(hinge, messageTo(hingeService, "IndigoVendorDefinedEvent", payload, false));
    uint64_t move = ++hingeMove;
    for (size_t i = 0; i < sizeof HingeRepeatsMs / sizeof *HingeRepeatsMs; i++) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, HingeRepeatsMs[i] * NSEC_PER_MSEC),
                       dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
            if (move != hingeMove) return;
            xpc_connection_send_message(hinge, messageTo(hingeService, "IndigoVendorDefinedEvent", payload, false));
        });
    }
    return true;
}

// USB HID keyboard page: A (4) through Right GUI (231).
enum { FirstKey = 4, LastKey = 231 };
static bool held[LastKey + 1];
static int heldCount;

static void key(xpc_connection_t c, int usage, bool down) {
    if (held[usage] == down) return;
    held[usage] = down;
    heldCount += down ? 1 : -1;
    xpc_object_t payload = xpc_dictionary_create_empty();
    xpc_dictionary_set_uint64(payload, "usageCode", (uint64_t)usage);
    xpc_dictionary_set_uint64(payload, "state", down ? 1 : 2);
    xpc_connection_send_message(c, message("IndigoKeyboardButtonEvent", payload, false));
}

// A key left down would keep repeating inside the simulator.
static void releaseKeys(xpc_connection_t c) {
    for (int usage = FirstKey; heldCount && usage <= LastKey; usage++) key(c, usage, false);
}

// A touch that starts on the home indicator belongs to the system: home and app switcher.
static const double HomeEdge = 0.975;

static bool valid(double n) { return n >= 0 && n <= 1; }

static double lastX, lastY;
static bool dragging, fromEdge;

// Nothing may stay pressed in the simulator when the caller goes quiet or this process ends.
static void letGo(xpc_connection_t c) {
    if (!heldCount && !dragging) return;
    releaseKeys(c);
    if (dragging) contact(c, End, lastX, lastY, fromEdge);
    dragging = false;
    probe(c, 1000);
}

static int serve(xpc_connection_t c) {
    struct pollfd input = { STDIN_FILENO, POLLIN, 0 };
    char line[256], op[16];
    setbuf(stdin, NULL);
    setbuf(stdout, NULL);
    puts("ready");
    for (;;) @autoreleasepool {
        int status = poll(&input, 1, dragging ? 3000 : heldCount ? 10000 : -1);
        if (status <= 0 || !fgets(line, sizeof line, stdin)) {
            if (status == 0) {
                letGo(c);
                continue;
            }
            return 0;
        }
        double x, y, ex, ey;
        int ms;
        if (sscanf(line, "%15s %lf %lf %lf %lf %d", op, &x, &y, &ex, &ey, &ms) != 6 ||
            !valid(x) || !valid(y) || !valid(ex) || !valid(ey) || ms < 0 || ms > 60000) return 3;
        if (!strcmp(op, "key")) {
            bool down = x > .5;
            if (ms < FirstKey || ms > LastKey) return 3;
            if (down && !probe(c, 180)) {
                puts("unsent");
                return 4;
            }
            key(c, ms, down);
            puts("ok");
            continue;
        }
        bool flip = !strcmp(op, "flip");
        if (flip || !strcmp(op, "hinge")) {
            if (flip) x = isSideways(panels, litPanel(panels, touched)) ? 0 : 1;
            puts(setHinge(x) ? "ok" : "refused");
            continue;
        }
        bool move = !strcmp(op, "move"), up = !strcmp(op, "up") || !strcmp(op, "cancel");
        // Only this reply guarantees that none of this command's input was sent.
        if (!move && !up && !probe(c, 180)) {
            puts("unsent");
            return 4;
        }
        if (dragging && !move && !up) {
            contact(c, End, lastX, lastY, fromEdge);
            dragging = false;
        }
        if (!move && !up) aim();
        if (move || up || !strcmp(op, "down")) {
            if ((move || up) && !dragging) { puts("expired"); continue; }
            if (!move && !up) fromEdge = y >= HomeEdge;
            contact(c, move ? Move : up ? End : Start, x, y, fromEdge);
            lastX = x;
            lastY = y;
            dragging = !up;
        } else if (!strcmp(op, "tap") || !strcmp(op, "double")) {
            for (int i = 0; i < (!strcmp(op, "double") ? 2 : 1); i++) {
                if (i) usleep(80000);
                contact(c, Start, x, y, false);
                usleep(ms * 1000);
                contact(c, End, x, y, false);
            }
        } else {
            bool home = !strcmp(op, "home");
            if (!home && strcmp(op, "swipe")) return 3;
            int steps = home ? 10 : MAX(3, (ms + 15) / 16);
            if (home) { x = ex = .5; y = .999; ey = .499; ms = 130; }
            for (int i = 0; i <= steps; i++) {
                double fraction = (double)i / steps;
                contact(c, i == 0 ? Start : i == steps ? End : Move,
                        x + (ex - x) * fraction, y + (ey - y) * fraction, home);
                if (i < steps) usleep(ms * 1000 / steps);
            }
        }
        if (!dragging && !probe(c, 1000)) return 4;
        puts("ok");
    }
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return 1;
        const char *error = versionError(loadedCoreSimulatorVersion());
        if (error) {
            puts(error);
            return 1;
        }
        NSString *developer = @(argv[1]);
        NSUUID *udid = [[NSUUID alloc] initWithUUIDString:@(argv[2])];
        xpc_connection_t c = connectDevice(developer, udid, touchService);
        if (!c || !probe(c, 3000)) return 1;
        panels = findPanels(developer, udid);
        if (panels.count > 1 && !connectHinge(developer, udid)) hinge = nil;
        int code = serve(c);
        letGo(c);
        return code;
    }
}
