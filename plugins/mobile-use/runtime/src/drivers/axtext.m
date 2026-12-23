// Simulator-only text input. Writes text at the caret of the focused text field
// through the accessibility bridge of CoreSimulator, so any script and emoji work and the
// simulator's pasteboard stays as it is.
// Bridge reference: idb, FBSimulatorControl/Commands/FBSimulatorAccessibilityCommands.m.
//
// stdin:  one text per line, as base64 of its UTF-8. EOF exits.
// stdout: one answer per line:
//         "field"  the text is in, and the app was told
//         "silent" the text is in, but multi-line views and search fields tell their app
//                  only about typed keys
//         "none"   nothing was changed
#import <AppKit/AppKit.h>
#include <dlfcn.h>

static const int64_t ReplyTimeoutMs = 3000;
static const int CaretTries = 12, ResultTries = 20;
static const useconds_t RetryDelay = 40000;

@protocol AccessibilityBridge
+ (id)sharedInstance;
+ (id)emptyResponse;
+ (id)sharedServiceContextForDeveloperDir:(NSString *)dir error:(NSError **)error;
- (id)defaultDeviceSetWithError:(NSError **)error;
- (NSArray *)availableDevices;
- (NSUUID *)UDID;
- (void)sendAccessibilityRequestAsync:(id)request completionQueue:(dispatch_queue_t)queue
                    completionHandler:(void (^)(id))handler;
- (void)setBridgeTokenDelegate:(id)delegate;
- (void)setSupportsDelegateTokens:(BOOL)supports;
- (void)setBridgeDelegateToken:(NSString *)token;
- (id)frontmostApplicationWithDisplayId:(unsigned)display bridgeDelegateToken:(NSString *)token;
- (id)macPlatformElementFromTranslation:(id)translation;
- (id)translation;
- (id)accessibilityAttributeValue:(NSString *)name;
- (BOOL)accessibilityIsAttributeSettable:(NSString *)name;
- (void)accessibilitySetValue:(id)value forAttribute:(NSString *)name;
@end

/** Carries the requests of the Mac's accessibility framework to the simulator. */
@interface Carrier : NSObject
@property (nonatomic, strong) id<AccessibilityBridge> device;
@end

@implementation Carrier
- (id (^)(id))accessibilityTranslationDelegateBridgeCallbackWithToken:(NSString *)token {
    return ^id(id request) {
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block id reply = nil;
        [self.device sendAccessibilityRequestAsync:request
                                   completionQueue:dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0)
                                 completionHandler:^(id response) {
            reply = response;
            dispatch_semaphore_signal(done);
        }];
        bool late = dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, ReplyTimeoutMs * NSEC_PER_MSEC));
        return late || !reply ? [(Class<AccessibilityBridge>)NSClassFromString(@"AXPTranslatorResponse") emptyResponse] : reply;
    };
}
- (CGRect)accessibilityTranslationConvertPlatformFrameToSystem:(CGRect)frame withToken:(NSString *)token { return frame; }
- (id)accessibilityTranslationRootParentWithToken:(NSString *)token { return nil; }
@end

static id<AccessibilityBridge> findDevice(NSString *developer, NSUUID *udid) {
    if (!udid || !dlopen("/Library/Developer/PrivateFrameworks/CoreSimulator.framework/CoreSimulator", RTLD_NOW)) return nil;
    Class<AccessibilityBridge> cls = (Class<AccessibilityBridge>)NSClassFromString(@"SimServiceContext");
    id<AccessibilityBridge> set = [[cls sharedServiceContextForDeveloperDir:developer error:NULL] defaultDeviceSetWithError:NULL];
    for (id<AccessibilityBridge> device in [set availableDevices]) if ([[device UDID] isEqual:udid]) return device;
    return nil;
}

static id<AccessibilityBridge> focusedElement(Carrier *carrier) {
    if (!dlopen("/System/Library/PrivateFrameworks/AccessibilityPlatformTranslation.framework/AccessibilityPlatformTranslation",
                RTLD_NOW)) return nil;
    NSString *token = NSUUID.UUID.UUIDString;
    id<AccessibilityBridge> translator = [(Class<AccessibilityBridge>)NSClassFromString(@"AXPTranslator") sharedInstance];
    [translator setBridgeTokenDelegate:carrier];
    [translator setSupportsDelegateTokens:YES];
    id<AccessibilityBridge> app = [translator frontmostApplicationWithDisplayId:0 bridgeDelegateToken:token];
    [app setBridgeDelegateToken:token];
    id<AccessibilityBridge> root = app ? [translator macPlatformElementFromTranslation:app] : nil;
    id<AccessibilityBridge> element = [root accessibilityAttributeValue:NSAccessibilityFocusedUIElementAttribute];
    [[element translation] setBridgeDelegateToken:token];
    return element;
}

static NSString *textOf(id<AccessibilityBridge> element, NSString *attribute) {
    id value = [element accessibilityAttributeValue:attribute];
    if ([value isKindOfClass:NSAttributedString.class]) value = [value string];
    return [value isKindOfClass:NSString.class] ? value : @"";
}

/** A web page answers with no caret until its accessibility has started. */
static bool readCaret(id<AccessibilityBridge> element, NSString **text, NSRange *caret) {
    for (int i = 0; i < CaretTries; i++, usleep(RetryDelay)) {
        id value = [element accessibilityAttributeValue:NSAccessibilitySelectedTextRangeAttribute];
        *text = textOf(element, NSAccessibilityValueAttribute);
        if (![value isKindOfClass:NSValue.class] || strcmp([value objCType], @encode(NSRange))) continue;
        *caret = [value rangeValue];
        // An empty field gives its placeholder as its value.
        if (!caret->location && [*text isEqual:textOf(element, NSAccessibilityPlaceholderValueAttribute)]) *text = @"";
        if (caret->location <= (*text).length && caret->length <= (*text).length - caret->location) return true;
    }
    return false;
}

static const char *insertText(id<AccessibilityBridge> element, NSString *insertion) {
    NSString *role = [element accessibilityAttributeValue:NSAccessibilityRoleAttribute];
    NSString *subrole = [element accessibilityAttributeValue:NSAccessibilitySubroleAttribute];
    bool isArea = [role isEqual:NSAccessibilityTextAreaRole];
    if (!isArea && ![role isEqual:NSAccessibilityTextFieldRole]) return "none";
    // A password reads as dots, and writing it back would replace it with them.
    if ([subrole isEqual:NSAccessibilitySecureTextFieldSubrole]) return "none";
    if (![element accessibilityIsAttributeSettable:NSAccessibilityValueAttribute]) return "none";
    NSString *before;
    NSRange caret;
    if (!readCaret(element, &before, &caret)) return "none";
    if (!isArea) {
        NSArray *lines = [insertion componentsSeparatedByCharactersInSet:NSCharacterSet.newlineCharacterSet];
        insertion = [lines componentsJoinedByString:@" "];
    }
    // From here on the caller cannot tell whether the text arrived, should this process die.
    puts("writing");
    fflush(stdout);
    [element accessibilitySetValue:[before stringByReplacingCharactersInRange:caret withString:insertion]
                      forAttribute:NSAccessibilityValueAttribute];
    bool changed = false;
    for (int i = 0; i < ResultTries && !changed; i++) {
        if (i) usleep(RetryDelay);
        changed = ![textOf(element, NSAccessibilityValueAttribute) isEqual:before];
    }
    if (!changed) return "none";
    [element accessibilitySetValue:[NSValue valueWithRange:NSMakeRange(caret.location + insertion.length, 0)]
                      forAttribute:NSAccessibilitySelectedTextRangeAttribute];
    return isArea || [subrole isEqual:NSAccessibilitySearchFieldSubrole] ? "silent" : "field";
}

static const char *answer(Carrier *carrier, NSString *line) {
    NSData *data = [[NSData alloc] initWithBase64EncodedString:line options:0];
    NSString *text = data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
    if (!text.length || !carrier.device) return "none";
    @try {
        id<AccessibilityBridge> element = focusedElement(carrier);
        return element ? insertText(element, text) : "none";
    } @catch (NSException *exception) {
        fprintf(stderr, "%s\n", exception.reason.UTF8String);
        return "none";
    }
}

int main(int argc, const char **argv) {
    if (argc != 3) return 2;
    // Finding the device takes most of the time, so one process serves many texts.
    Carrier *carrier = [Carrier new];
    @autoreleasepool {
        carrier.device = findDevice(@(argv[1]), [[NSUUID alloc] initWithUUIDString:@(argv[2])]);
    }
    char *line = NULL;
    size_t capacity = 0;
    for (ssize_t length; (length = getline(&line, &capacity, stdin)) > 0;) {
        @autoreleasepool {
            while (length && isspace(line[length - 1])) line[--length] = 0;
            puts(answer(carrier, @(line)));
            fflush(stdout);
        }
    }
    free(line);
    return 0;
}
