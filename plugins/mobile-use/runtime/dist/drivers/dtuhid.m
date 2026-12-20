// Simulator-only digitizer client. Protocol reference: idb, FBSimulatorControl/HID/
// DTUHIDModels.swift, SimulatorDigitizerHIDTransport.swift and SimulatorHIDTypes.swift.
// Resolve private interfaces at runtime. Never announce readiness without a reply.
#import <Foundation/Foundation.h>
#import <xpc/xpc.h>
#include <dlfcn.h>
#include <poll.h>
#include <unistd.h>
#include <math.h>

@protocol SimulatorService
+ (id)sharedServiceContextForDeveloperDir:(NSString *)dir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSArray *)availableDevices;
- (NSUUID *)UDID;
- (mach_port_t)lookup:(NSString *)service error:(NSError **)error;
@end

static const char *service = "com.apple.coredevice.feature.remote.hid.digitizer";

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

static xpc_connection_t connectDevice(NSString *developer, NSUUID *udid) {
    if (!udid) return nil;
    xpc_endpoint_t (*endpoint)(mach_port_t, int, int) =
        dlsym(RTLD_DEFAULT, "xpc_endpoint_create_mach_port_4sim");
    void (*enable)(xpc_connection_t) = dlsym(RTLD_DEFAULT, "xpc_connection_enable_sim2host_4sim");
    if (!endpoint || !enable) return nil;
    Class<SimulatorService> cls = (Class<SimulatorService>)NSClassFromString(@"SimServiceContext");
    id<SimulatorService> context = [cls sharedServiceContextForDeveloperDir:developer error:NULL];
    id<SimulatorService> set = [context defaultDeviceSetWithError:NULL];
    for (id<SimulatorService> device in set.availableDevices) {
        if (![device.UDID isEqual:udid]) continue;
        mach_port_t port = [device lookup:@(service) error:NULL];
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

static xpc_object_t message(const char *type, xpc_object_t payload, bool barrier) {
    xpc_object_t m = xpc_dictionary_create_empty();
    xpc_dictionary_set_string(m, "featureIdentifier", service);
    xpc_dictionary_set_string(m, "messageType", type);
    xpc_dictionary_set_bool(m, "isBarrier", barrier);
    xpc_dictionary_set_value(m, "payload", payload);
    return m;
}

static bool probe(xpc_connection_t c, int timeoutMs) {
    xpc_object_t key = xpc_dictionary_create_empty();
    xpc_dictionary_set_uint64(key, "usageCode", 0); // No key pressed
    xpc_dictionary_set_uint64(key, "state", 2);
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    xpc_connection_send_message_with_reply(c, message("IndigoKeyboardButtonEvent", key, true),
        dispatch_get_global_queue(0, 0), ^(xpc_object_t reply) {
            if (xpc_get_type(reply) == XPC_TYPE_DICTIONARY) dispatch_semaphore_signal(sem);
        });
    return dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, timeoutMs * NSEC_PER_MSEC)) == 0;
}

enum Phase { Start, Move, End };
static void contact(xpc_connection_t c, enum Phase phase, double x, double y, bool bottom) {
    xpc_object_t point = xpc_dictionary_create_empty();
    xpc_dictionary_set_double(point, "x", x);
    xpc_dictionary_set_double(point, "y", y);
    xpc_object_t payload = xpc_dictionary_create_empty();
    xpc_dictionary_set_value(payload, "pointOne", point);
    xpc_dictionary_set_uint64(payload, "eventType", phase);
    xpc_dictionary_set_uint64(payload, "edge", bottom ? 3 : 0);
    xpc_dictionary_set_uint64(payload, "target", 0);
    xpc_connection_send_message(c, message("IndigoDigitizerEvent", payload, false));
}

static bool valid(double n) { return n >= 0 && n <= 1; }

static int serve(xpc_connection_t c) {
    double lastX = 0, lastY = 0;
    bool dragging = false;
    struct pollfd input = { STDIN_FILENO, POLLIN, 0 };
    char line[256], op[16];
    setbuf(stdin, NULL);
    setbuf(stdout, NULL);
    puts("ready");
    for (;;) @autoreleasepool {
        int status = poll(&input, 1, dragging ? 3000 : -1);
        if (status <= 0 || !fgets(line, sizeof line, stdin)) {
            if (dragging) {
                contact(c, End, lastX, lastY, false);
                probe(c, 1000);
                dragging = false;
            }
            if (status == 0) continue;
            return 0;
        }
        double x, y, ex, ey;
        int ms;
        if (sscanf(line, "%15s %lf %lf %lf %lf %d", op, &x, &y, &ex, &ey, &ms) != 6 ||
            !valid(x) || !valid(y) || !valid(ex) || !valid(ey) || ms < 0 || ms > 60000) return 3;
        bool move = !strcmp(op, "move"), up = !strcmp(op, "up") || !strcmp(op, "cancel");
        // Only this reply guarantees that none of this command's input was sent.
        if (!move && !up && !probe(c, 180)) {
            puts("unsent");
            return 4;
        }
        if (dragging && !move && !up) {
            contact(c, End, lastX, lastY, false);
            dragging = false;
        }
        if (move || up || !strcmp(op, "down")) {
            if ((move || up) && !dragging) { puts("expired"); continue; }
            contact(c, move ? Move : up ? End : Start, x, y, false);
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
        xpc_connection_t c = connectDevice(@(argv[1]), [[NSUUID alloc] initWithUUIDString:@(argv[2])]);
        return c && probe(c, 3000) ? serve(c) : 1;
    }
}
