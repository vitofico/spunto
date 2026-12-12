# Keep the save state machine addressable by the original-profile mapping compiler.
# Merging it into an unprofiled coroutine drops its post-startup profile flag.
-keep,allowobfuscation class io.theficos.spunto.data.local.NotesRepository$save$3 {
    java.lang.Object invokeSuspend(java.lang.Object);
}

# ART rejected the optimized editor on startup (VerifyError on API 35 and 36).
# Keep only the Compose entry point out of R8 optimization. Its Dp argument
# gives the JVM method a Kotlin-generated suffix.
-keep,allowobfuscation class io.theficos.spunto.ComposerKt {
    public static void Composer-*(...);
}
