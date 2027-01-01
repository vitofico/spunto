package io.theficos.spunto;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

// The provider runs in the test APK's own process, outside the app's Kotlin runtime.
public final class BlockingPhotoProvider extends ContentProvider {
    private volatile CountDownLatch release = new CountDownLatch(1);
    private final AtomicBoolean started = new AtomicBoolean();
    private final AtomicLong written = new AtomicLong();

    @Override public boolean onCreate() { return true; }
    @Override public String getType(Uri uri) { return "image/png"; }

    @Override public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        boolean large = "/large".equals(uri.getPath());
        if (!large && !"/synthetic".equals(uri.getPath()) || !"r".equals(mode)) {
            throw new FileNotFoundException("Only the synthetic image is available");
        }
        final ParcelFileDescriptor[] pipe;
        try {
            pipe = ParcelFileDescriptor.createPipe();
        } catch (IOException e) {
            throw new FileNotFoundException("Cannot create synthetic image pipe");
        }
        CountDownLatch gate = release;
        Thread writer = new Thread(() -> {
            try (var output = new ParcelFileDescriptor.AutoCloseOutputStream(pipe[1])) {
                started.set(true);
                if (large) {
                    // Far more than any image the app accepts; the reader is expected to hang up.
                    byte[] block = new byte[64 * 1024];
                    while (written.get() < 40_000_000L) {
                        // Counted first: the reader may hang up while this block is being written.
                        written.addAndGet(block.length);
                        output.write(block);
                    }
                    return;
                }
                if (gate.await(20, TimeUnit.SECONDS)) {
                    output.write(new byte[]{1, 2, 3, 4});
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } catch (IOException closed) {
                // A cancelled read closes the other end of the pipe.
            }
        }, "synthetic-photo");
        writer.setDaemon(true);
        writer.start();
        return pipe[0];
    }

    @Override public Bundle call(String method, String arg, Bundle extras) {
        if ("reset".equals(method)) {
            release.countDown();
            release = new CountDownLatch(1);
            started.set(false);
            written.set(0);
        } else if ("release".equals(method)) {
            release.countDown();
        }
        Bundle result = new Bundle();
        result.putBoolean("started", started.get());
        result.putLong("written", written.get());
        return result;
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection,
                                  String[] args, String order) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { return null; }
    @Override public int delete(Uri uri, String selection, String[] args) { return 0; }
    @Override public int update(Uri uri, ContentValues values, String selection,
                                String[] args) { return 0; }
}
