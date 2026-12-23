// The built-in screens of a simulator. Shared by simvideo.m and dtuhid.m.
//
// iPhone Duo has two. Both keep a framebuffer all the time and both report that they are
// powered on, so the only sign of the lit one is its picture: the other one is black.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurfaceObjC.h>
#include <dlfcn.h>

@protocol SimulatorPanel
+ (id)sharedServiceContextForDeveloperDir:(NSString *)dir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSArray *)availableDevices;
- (NSUUID *)UDID;
- (id)io;
- (NSArray *)ioPorts;
- (id)descriptor;
- (id)state;
- (unsigned short)displayClass;
- (IOSurface *)framebufferSurface;
- (IOSurface *)ioSurface;
- (void)registerCallbackWithUUID:(NSUUID *)uuid ioSurfacesChangeCallback:(void (^)(id, id))callback;
- (void)registerCallbackWithUUID:(NSUUID *)uuid ioSurfaceChangeCallback:(void (^)(id))callback;
- (void)registerCallbackWithUUID:(NSUUID *)uuid damageRectanglesCallback:(void (^)(NSArray *))callback;
@end

@protocol SimulatorDevice
- (unsigned long long)state;
@end

@interface Panel : NSObject
@property (nonatomic, strong) id<SimulatorDevice> device;
@property (nonatomic, strong) id<SimulatorPanel> screen;
@end
@implementation Panel
@end

static bool responds(id object, SEL selector) { return [object respondsToSelector:selector]; }

static IOSurface *surfaceOf(id<SimulatorPanel> screen) {
    if (responds(screen, @selector(framebufferSurface))) {
        IOSurface *surface = [screen framebufferSurface];
        if (surface) return surface;
    }
    return responds(screen, @selector(ioSurface)) ? [screen ioSurface] : nil;
}

static NSArray<Panel *> *findPanels(NSString *developer, NSUUID *udid) {
    NSMutableArray<Panel *> *found = [NSMutableArray array];
    if (!udid || !dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator",
                         RTLD_NOW | RTLD_GLOBAL)) return found;
    Class<SimulatorPanel> cls = (Class<SimulatorPanel>)NSClassFromString(@"SimServiceContext");
    id<SimulatorPanel> context = [cls sharedServiceContextForDeveloperDir:developer error:NULL];
    id<SimulatorPanel> set = [context defaultDeviceSetWithError:NULL];
    for (id<SimulatorPanel> device in set.availableDevices) {
        if (![device.UDID isEqual:udid]) continue;
        for (id port in [[device io] ioPorts]) {
            if (!responds(port, @selector(descriptor))) continue;
            id<SimulatorPanel> screen = [port descriptor];
            if (!responds(screen, @selector(registerCallbackWithUUID:damageRectanglesCallback:))) continue;
            if (!responds(screen, @selector(framebufferSurface)) && !responds(screen, @selector(ioSurface))) continue;
            if (!responds(screen, @selector(state))) continue;
            id<SimulatorPanel> state = [screen state];
            // displayClass 0 is the device's own screen. CarPlay and external displays differ.
            if (!responds(state, @selector(displayClass)) || [state displayClass] != 0) continue;
            Panel *panel = [Panel new];
            panel.device = (id<SimulatorDevice>)device;
            panel.screen = screen;
            [found addObject:panel];
        }
    }
    return found;
}

/** Looks at a sparse grid of pixels. An unlit panel is black everywhere. */
static bool isLit(IOSurface *surface) {
    enum { Columns = 48, Rows = 72, Black = 12 };
    if (!surface || surface.bytesPerElement != 4 || surface.width < Columns || surface.height < Rows) return surface != nil;
    if ([surface lockWithOptions:kIOSurfaceLockReadOnly seed:NULL] != kIOReturnSuccess) return true;
    const uint8_t *base = surface.baseAddress;
    bool lit = false;
    for (int row = 0; row < Rows && !lit; row++) {
        const uint8_t *line = base + (size_t)((row + .5) * surface.height / Rows) * surface.bytesPerRow;
        for (int column = 0; column < Columns && !lit; column++) {
            const uint8_t *pixel = line + (size_t)((column + .5) * surface.width / Columns) * 4;
            lit = pixel[0] > Black || pixel[1] > Black || pixel[2] > Black;
        }
    }
    [surface unlockWithOptions:kIOSurfaceLockReadOnly seed:NULL];
    return lit;
}

/** Keeps the current panel for as long as it is lit, or while no other one is. */
static Panel *litPanel(NSArray<Panel *> *panels, Panel *current) {
    if (panels.count < 2) {
        Panel *only = panels.firstObject;
        return surfaceOf(only.screen) ? only : nil;
    }
    if (current && isLit(surfaceOf(current.screen))) return current;
    Panel *fallback = current;
    for (Panel *panel in panels) {
        IOSurface *surface = surfaceOf(panel.screen);
        if (panel != current && isLit(surface)) return panel;
        // Nothing lit yet, as during boot: a foldable starts closed, on its smaller screen.
        IOSurface *best = surfaceOf(fallback.screen);
        if (!current && surface && (!best || surface.width * surface.height < best.width * best.height)) fallback = panel;
    }
    return fallback;
}

/** The inner screen of a foldable is mounted sideways: its picture needs a clockwise quarter turn. */
static bool isSideways(NSArray<Panel *> *panels, Panel *panel) {
    if (panels.count < 2) return false;
    IOSurface *own = surfaceOf(panel.screen);
    for (Panel *other in panels) {
        IOSurface *surface = surfaceOf(other.screen);
        if (other != panel && surface.width * surface.height >= own.width * own.height) return false;
    }
    return own.height > own.width;
}
