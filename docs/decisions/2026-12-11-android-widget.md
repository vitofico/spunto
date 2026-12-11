# A smaller Android quick-capture widget

Use Android's built-in `RemoteViews` for the home-screen widget. This revises
the Glance choice in [specification 02](../02-spec.md) for quick capture.
The app UI stays in Compose. The widget only needs a compact capture bar and
an optional daily slip. Both fit in one layout, also used by the widget picker.
Glance shipped a general-purpose library of layouts for many more combinations.

Keep the provider component and the device preferences unchanged across upgrades.
Refresh existing instances on package replacement. The pencil opens capture,
and the microphone starts dictation when enabled. The taller layout shows the
daily slip starting at 110 dp. App lock and disabled quick capture suppress the
slip. Updates also clear the text and click actions from reused launcher views.

Android 12 and later select the layout and palette in the launcher. Earlier
versions use the widget's portrait and landscape height options and the
current system mode at update time. The Quick Settings tiles are unchanged.

On an Android 15 emulator, a test host bound the widget on the old build
and kept the same widget ID across an in-place APK upgrade. The pencil,
label and microphone remained visible in the same positions. Tapping the
label opened capture. Tapping the microphone opened capture and prompted
for microphone access. This check used no microphone input.

## Release APK size

The baseline is [Android 2026.12.11.2](https://github.com/vitofico/spunto/releases/tag/android/2026.12.11.2)
at `d333762`. Both builds used the same version, JDK 21, API 35, Gradle
wrapper, R8 and resource shrinking. All 1,435 entries in the unsigned
baseline matched the contents of the public APK after decompression. The
signed comparison used one temporary 3,072-bit RSA key and Build Tools 34
for both APKs. The signed baseline matched the published file size.

| Bytes | Baseline | RemoteViews |
|---|---:|---:|
| Unsigned APK | 5,167,766 | 4,519,949 |
| Test-signed APK | 5,283,389 | 4,565,492 |
| Compressed DEX | 3,002,544 | 2,880,908 |
| Resource table | 722,780 | 599,500 |
| Compressed XML | 394,591 | 78,073 |

The signed saving was 717,897 bytes (13.59%). Packaged XML files fell from
1,152 to 192. All three fonts, both WebP files and all eight native library
files were byte-identical after extraction. Both builds retained the baseline
profile and metadata.

Half the published APK allows at most **2,641,694 bytes**. The two compressed
DEX entries alone exceed that by **239,214 bytes**, even giving every other
entry, ZIP headers and signatures zero cost. With the rest of the signed APK
unchanged, compressed code would have to shrink by another 1,923,798 bytes (66.8%).
This rules out reaching half by removing assets or packaging overhead while
keeping the current compiled code. A different implementation could produce
different code.

For a separate compression experiment, raw DEFLATE at level 9 reduced the
new DEX total to 2,876,723 bytes. Running Build Tools 34 `aapt2 optimize`
with `--collapse-resource-names --deduplicate-entry-values --enable-sparse-encoding`
on a copy reduced the table to 507,580 bytes. Even counting only those two
parts gives 3,384,303 bytes. The shipping build keeps resource names intact.

### Reproduce the comparison

In each checkout run `android/scripts/dgradle --no-daemon --no-build-cache :app:clean :app:assembleRelease`.
Save each `android/app/build/outputs/apk/release/app-release-unsigned.apk`
separately. For signed comparisons, sign both with the same test key and
`apksigner`. Signature and alignment sizes can vary. Measure the complete
file and the compressed ZIP entries separately.

```sh
python3 - before.apk after.apk <<'PY'
import sys, zipfile, zlib
from pathlib import Path

before, after = map(Path, sys.argv[1:])
target = before.stat().st_size // 2
for apk in (before, after):
    with zipfile.ZipFile(apk) as archive:
        assert archive.testzip() is None
        dex = [e for e in archive.infolist() if e.filename.endswith(".dex")]
        code = sum(e.compress_size for e in dex)
        table = archive.getinfo("resources.arsc").compress_size
        level9 = 0
        for entry in dex:
            compressor = zlib.compressobj(9, zlib.DEFLATED, -15)
            level9 += len(compressor.compress(archive.read(entry)) + compressor.flush())
        print(apk, "total", apk.stat().st_size, "DEX", code, "table", table,
              "DEX over target", code - target, "DEX level 9", level9)
PY
```
