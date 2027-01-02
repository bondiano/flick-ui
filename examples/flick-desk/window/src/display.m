// The fixture generates at most one input per refresh. AppKit follows the
// window between displays, including changes to the ProMotion refresh rate.
#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>

static void (*onRefresh)(void);

#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
static CADisplayLink *clockLink API_AVAILABLE(macos(14.0));

@interface DeskDisplay : NSObject
@end

@implementation DeskDisplay
+ (void)tick:(CADisplayLink *)link API_AVAILABLE(macos(14.0)) {
    if (onRefresh) onRefresh();
}
@end

static NSWindow *deskWindow(void) {
    NSWindow *window = NSApp.keyWindow ?: NSApp.mainWindow;
    if (window) return window;
    for (NSWindow *candidate in NSApp.windows) {
        if (candidate.isVisible) return candidate;
    }
    return nil;
}
#endif

void desk_display(void (*tick)(void)) {
    if (!tick) {
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
        if (@available(macOS 14.0, *)) {
            [clockLink invalidate];
            clockLink = nil;
        }
#endif
        onRefresh = NULL;
        return;
    }
#if __MAC_OS_X_VERSION_MAX_ALLOWED >= 140000
    if (@available(macOS 14.0, *)) {
        if (clockLink) return;
        NSWindow *window = deskWindow();
        if (!onRefresh && window.screen.maximumFramesPerSecond > 0) {
            onRefresh = tick;
            clockLink = [window displayLinkWithTarget:DeskDisplay.class selector:@selector(tick:)];
            float hz = MIN(120, window.screen.maximumFramesPerSecond);
            clockLink.preferredFrameRateRange = CAFrameRateRangeMake(hz, hz, hz);
            [clockLink addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
            fprintf(stderr, "desk.clock,display,%g\n", hz);
            return;
        }
    }
#endif
    // Older SDKs and systems have no NSWindow display link. Report the
    // fallback and keep it consistent for the entire run.
    if (!onRefresh) fprintf(stderr, "desk.clock,unpaced,0\n");
    onRefresh = tick;
    tick();
}
