#include <jni.h>
#include <stdint.h>
#include "flick_ui.h"

static flick_ui_t *session(jlong address) {
    return (flick_ui_t *)(intptr_t)address;
}

JNIEXPORT jlong JNICALL Java_dev_flick_ui_NativeWire_create(
    JNIEnv *env, jobject self, jbyteArray image, jint version
) {
    (void)self;
    if (!image || (uint32_t)version != FLICK_UI_ABI_VERSION ||
        flick_ui_abi_version() != FLICK_UI_ABI_VERSION) return 0;
    jsize count = (*env)->GetArrayLength(env, image);
    if (count < 1) return 0;
    jbyte *data = (*env)->GetByteArrayElements(env, image, NULL);
    if (!data) return 0;
    flick_ui_t *ui = flick_ui_new((const uint8_t *)data, (size_t)count, "Native.Demo", (uint32_t)version);
    (*env)->ReleaseByteArrayElements(env, image, data, JNI_ABORT);
    return (jlong)(intptr_t)ui;
}

JNIEXPORT jboolean JNICALL Java_dev_flick_ui_NativeWire_dispatch(
    JNIEnv *env, jobject self, jlong address, jbyteArray message
) {
    (void)self;
    if (!address || !message) return JNI_FALSE;
    jsize count = (*env)->GetArrayLength(env, message);
    jbyte *data = (*env)->GetByteArrayElements(env, message, NULL);
    if (!data) return JNI_FALSE;
    bool ok = flick_ui_send(session(address), (const uint8_t *)data, (size_t)count);
    (*env)->ReleaseByteArrayElements(env, message, data, JNI_ABORT);
    return ok ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jbyteArray JNICALL Java_dev_flick_ui_NativeWire_read(
    JNIEnv *env, jobject self, jlong address
) {
    (void)self;
    if (!address) return NULL;
    size_t count = 0;
    const uint8_t *bytes = flick_ui_snapshot(session(address), &count);
    if (!bytes || count > INT32_MAX) return NULL;
    jbyteArray copy = (*env)->NewByteArray(env, (jsize)count);
    if (copy) (*env)->SetByteArrayRegion(env, copy, 0, (jsize)count, (const jbyte *)bytes);
    return copy;
}

JNIEXPORT void JNICALL Java_dev_flick_ui_NativeWire_destroy(
    JNIEnv *env, jobject self, jlong address
) {
    (void)env;
    (void)self;
    if (address) {
        flick_ui_close(session(address));
        flick_ui_free(session(address));
    }
}
