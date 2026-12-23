// Simulator-only screen encoder. Reads the live framebuffer IOSurface through
// CoreSimulator and hardware-encodes H.264 (AVCC) with VideoToolbox.
// Display lookup reference: idb, FBSimulatorControl/Framebuffer/FBFramebuffer.m.
//
// stdout packets: u32 length | u8 type | u64 ptsUs | payload   (big endian, length covers type+pts+payload)
//   type 1 config   u16 width | u16 height | avcC
//                   The size is that of the upright picture. When it is on its side compared
//                   with the coded one, the viewer turns the picture clockwise.
//   type 2 keyframe AVCC access unit
//   type 3 delta    AVCC access unit
// stdin: 'k' forces a keyframe. EOF exits.
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <VideoToolbox/VideoToolbox.h>
#include <mach/mach_time.h>
#include <unistd.h>
#import "simpanels.h"

enum PacketType { PacketConfig = 1, PacketKey = 2, PacketDelta = 3 };
static const int MaxQueuedPackets = 3;
static const int MaxEncodesInFlight = 2; // One encode can exceed a 16.7 ms frame.
static const int64_t SettleDelaysMs[] = { 60, 160, 400 };

// The first picture can be missed: a screen may get its surface just after we look for it.
static const int64_t FirstFramePollMs = 40, StuckEncoderUs = 1200000;

static dispatch_queue_t encodeQueue, writeQueue;
static NSArray<Panel *> *panels;
static Panel *panel;
static VTCompressionSessionRef session;
static size_t sessionWidth, sessionHeight;
static bool sessionSideways;
static NSData *sentConfig;
static bool dirty, forceKey = true;
static int encodesInFlight, queuedPackets;
static uint64_t settleGeneration, lastEncodeAt;
static uintptr_t sessionGeneration;

static uint64_t nowUs(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW) / 1000; }

static void writeAll(const void *bytes, size_t length) {
    const uint8_t *p = bytes;
    while (length) {
        ssize_t n = write(STDOUT_FILENO, p, length);
        if (n <= 0) _exit(0);
        p += n;
        length -= (size_t)n;
    }
}

static void encodeIfNeeded(void);

static void sendPacket(enum PacketType type, uint64_t pts, NSData *payload) {
    NSMutableData *packet = [NSMutableData dataWithCapacity:payload.length + 13];
    uint32_t length = CFSwapInt32HostToBig((uint32_t)payload.length + 9);
    uint8_t kind = type;
    uint64_t stamp = CFSwapInt64HostToBig(pts);
    [packet appendBytes:&length length:4];
    [packet appendBytes:&kind length:1];
    [packet appendBytes:&stamp length:8];
    [packet appendData:payload];
    queuedPackets++;
    dispatch_async(writeQueue, ^{
        writeAll(packet.bytes, packet.length);
        dispatch_async(encodeQueue, ^{
            queuedPackets--;
            encodeIfNeeded();
        });
    });
}

static void sendConfigIfChanged(CMFormatDescriptionRef format, uint64_t pts) {
    NSDictionary *atoms = (__bridge NSDictionary *)CMFormatDescriptionGetExtension(
        format, kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms);
    NSData *avcC = atoms[@"avcC"];
    if (![avcC isKindOfClass:NSData.class]) return;
    size_t width = sessionSideways ? sessionHeight : sessionWidth, height = sessionSideways ? sessionWidth : sessionHeight;
    uint16_t size[2] = { CFSwapInt16HostToBig((uint16_t)width), CFSwapInt16HostToBig((uint16_t)height) };
    NSMutableData *config = [NSMutableData dataWithBytes:size length:4];
    [config appendData:avcC];
    if ([config isEqualToData:sentConfig]) return;
    sentConfig = config;
    sendPacket(PacketConfig, pts, config);
}

static void onEncoded(void *refcon, void *frame, OSStatus status, VTEncodeInfoFlags flags, CMSampleBufferRef sample) {
    if (sample) CFRetain(sample);
    dispatch_async(encodeQueue, ^{
        // A frame of a session that has been replaced no longer counts.
        if ((uintptr_t)frame != sessionGeneration) {
            if (sample) CFRelease(sample);
            return;
        }
        encodesInFlight--;
        if (status == noErr && sample && CMSampleBufferDataIsReady(sample)) {
            NSArray *attachments = (__bridge NSArray *)CMSampleBufferGetSampleAttachmentsArray(sample, false);
            bool key = ![[attachments.firstObject objectForKey:(__bridge id)kCMSampleAttachmentKey_NotSync] boolValue];
            uint64_t pts = (uint64_t)CMSampleBufferGetPresentationTimeStamp(sample).value;
            if (key) sendConfigIfChanged(CMSampleBufferGetFormatDescription(sample), pts);
            CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
            size_t length = CMBlockBufferGetDataLength(block);
            NSMutableData *data = [NSMutableData dataWithLength:length];
            if (CMBlockBufferCopyDataBytes(block, 0, length, data.mutableBytes) == noErr) {
                sendPacket(key ? PacketKey : PacketDelta, pts, data);
            }
        } else {
            forceKey = true;
        }
        if (sample) CFRelease(sample);
        encodeIfNeeded();
    });
}

static void setProperty(CFStringRef key, CFTypeRef value) { VTSessionSetProperty(session, key, value); }

static void closeSession(void) {
    if (!session) return;
    VTCompressionSessionInvalidate(session);
    CFRelease(session);
    session = NULL;
    sessionGeneration++;
    encodesInFlight = 0;
}

static bool openSession(size_t sourceWidth, size_t sourceHeight) {
    // H.264 with 4:2:0 color has no odd sizes.
    size_t width = sourceWidth & ~(size_t)1, height = sourceHeight & ~(size_t)1;
    if (session && width == sessionWidth && height == sessionHeight) return true;
    closeSession();
    // EnableLowLatencyRateControl stalls on phone-sized portrait surfaces, so rely on RealTime without reordering.
    if (VTCompressionSessionCreate(NULL, (int32_t)width, (int32_t)height, kCMVideoCodecType_H264,
            NULL, NULL, NULL, onEncoded, NULL, &session) != noErr) session = NULL;
    if (!session) return false;
    // About 0.125 bit per pixel at 60 fps keeps text crisp while loopback bandwidth is free.
    int bitrate = MAX(8000000, (int)(width * height * 60 / 8));
    setProperty(kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
    setProperty(kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
    setProperty(kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_High_AutoLevel);
    setProperty(kVTCompressionPropertyKey_AverageBitRate, (__bridge CFNumberRef)@(bitrate));
    setProperty(kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, kCFBooleanTrue);
    setProperty(kVTCompressionPropertyKey_ExpectedFrameRate, (__bridge CFNumberRef)@60);
    setProperty(kVTCompressionPropertyKey_MaxKeyFrameInterval, (__bridge CFNumberRef)@36000);
    setProperty(kVTCompressionPropertyKey_ColorPrimaries, kCMFormatDescriptionColorPrimaries_ITU_R_709_2);
    setProperty(kVTCompressionPropertyKey_TransferFunction, kCMFormatDescriptionTransferFunction_ITU_R_709_2);
    setProperty(kVTCompressionPropertyKey_YCbCrMatrix, kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2);
    VTCompressionSessionPrepareToEncodeFrames(session);
    sessionWidth = width;
    sessionHeight = height;
    sessionSideways = isSideways(panels, panel);
    sentConfig = nil;
    forceKey = true;
    return true;
}

static CVPixelBufferRef copyPicture(void) {
    IOSurface *surface = surfaceOf(panel.screen);
    CVPixelBufferRef pixels = NULL;
    if (!surface || CVPixelBufferCreateWithIOSurface(NULL, (__bridge IOSurfaceRef)surface, NULL, &pixels) != kCVReturnSuccess) return NULL;
    return pixels;
}

// Latest frame wins: damage during an encode or a slow reader collapses into one newer frame.
static void encodeIfNeeded(void) {
    if (!dirty || encodesInFlight >= MaxEncodesInFlight || queuedPackets >= MaxQueuedPackets) return;
    CVPixelBufferRef pixels = copyPicture();
    if (!pixels) return;
    dirty = false;
    if (openSession(CVPixelBufferGetWidth(pixels), CVPixelBufferGetHeight(pixels))) {
        NSDictionary *options = forceKey ? @{ (id)kVTEncodeFrameOptionKey_ForceKeyFrame: @YES } : nil;
        if (VTCompressionSessionEncodeFrame(session, pixels, CMTimeMake((int64_t)nowUs(), 1000000), kCMTimeInvalid,
                (__bridge CFDictionaryRef)options, (void *)sessionGeneration, NULL) == noErr) {
            forceKey = false;
            encodesInFlight++;
            lastEncodeAt = nowUs();
        }
    }
    CVPixelBufferRelease(pixels);
}

static void markDirty(void) {
    dirty = true;
    encodeIfNeeded();
    // Rate control leaves the last moving frame soft. Re-encode it once the screen settles.
    uint64_t generation = ++settleGeneration;
    for (size_t i = 0; i < sizeof SettleDelaysMs / sizeof *SettleDelaysMs; i++) {
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, SettleDelaysMs[i] * NSEC_PER_MSEC), encodeQueue, ^{
            if (generation != settleGeneration) return;
            dirty = true;
            encodeIfNeeded();
        });
    }
}

static void screenChanged(void) {
    Panel *lit = litPanel(panels, panel);
    if (!lit) return;
    if (lit != panel) forceKey = true;
    panel = lit;
    markDirty();
}

static void observe(id<SimulatorPanel> screen) {
    NSUUID *token = NSUUID.UUID;
    void (^changed)(void) = ^{ dispatch_async(encodeQueue, ^{ screenChanged(); }); };
    // The surface is replaced on boot. Damage covers everything else, including folding.
    if (responds(screen, @selector(registerCallbackWithUUID:ioSurfacesChangeCallback:))) {
        [screen registerCallbackWithUUID:token ioSurfacesChangeCallback:^(id a, id b) { changed(); }];
    } else if (responds(screen, @selector(registerCallbackWithUUID:ioSurfaceChangeCallback:))) {
        [screen registerCallbackWithUUID:token ioSurfaceChangeCallback:^(id a) { changed(); }];
    }
    [screen registerCallbackWithUUID:token damageRectanglesCallback:^(NSArray *rects) { changed(); }];
}

/** A still screen reports nothing, so keep asking until the first picture is out. */
static void pollFirstFrame(void) {
    if (sentConfig) return;
    if (encodesInFlight && nowUs() - lastEncodeAt > StuckEncoderUs) closeSession();
    if (!encodesInFlight) {
        forceKey = true;
        screenChanged();
    }
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, FirstFramePollMs * NSEC_PER_MSEC), encodeQueue, ^{ pollFirstFrame(); });
}

enum { Booted = 3, BootCheckSeconds = 2 };

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return 1;
        signal(SIGPIPE, SIG_IGN);
        dispatch_queue_attr_t interactive =
            dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0);
        encodeQueue = dispatch_queue_create("mobile-use.encode", interactive);
        writeQueue = dispatch_queue_create("mobile-use.write", interactive);
        panels = findPanels(@(argv[1]), [[NSUUID alloc] initWithUUIDString:@(argv[2])]);
        if (!panels.count) {
            fputs("display unavailable\n", stderr);
            return 1;
        }
        for (Panel *each in panels) observe(each.screen);
        dispatch_async(encodeQueue, ^{ pollFirstFrame(); });
        dispatch_source_t input = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, encodeQueue);
        dispatch_source_set_event_handler(input, ^{
            char buffer[64];
            ssize_t n = read(STDIN_FILENO, buffer, sizeof buffer);
            if (n <= 0) _exit(0);
            if (memchr(buffer, 'k', (size_t)n)) {
                forceKey = true;
                markDirty();
            }
        });
        dispatch_resume(input);
        // The last picture of a device that was shut down elsewhere would stay up for ever.
        dispatch_source_t alive = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, encodeQueue);
        dispatch_source_set_timer(alive, DISPATCH_TIME_NOW, BootCheckSeconds * NSEC_PER_SEC, NSEC_PER_SEC / 2);
        dispatch_source_set_event_handler(alive, ^{
            if (panels.firstObject.device.state != Booted) _exit(0);
        });
        dispatch_resume(alive);
        dispatch_main();
    }
}
