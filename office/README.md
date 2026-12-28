# Mamarbz, the Office app (Google Play)

The name people see is **Mamarbz** (`app_name` in `strings.xml`, `manifest.webmanifest`, the sign-in page and the page title).

A small Android app that opens the back office (`https://mamarbz.com`) full screen, using the phone's browser (Trusted Web Activity).
There is no app code here: change the website and deploy it, and the app shows the change. Build a new version only for the app's
name, icon, colours, address or a newer required Android API level.

- Package `ph.marbingo.office` (permanent). Separate from the field app in `android/`: other project, key and toolchain.
- Icons: `node office/tools/generate-icons.cjs`. The Play Console store icon is `office/store/play-icon-512.png`.
- **No address bar** depends on `https://mamarbz.com/.well-known/assetlinks.json` (served by nginx) listing the SHA-256 of
  **Google's app signing key** (Play Console → App signing). The upload key's is listed too, for builds installed by hand.
- Upload key: `/home/marbbuild/keystores/marbingo-office-upload.{keystore,properties}` (mode 600, never in git). Back it up off-server.
  If it is lost, ask Google for an upload key reset in Play Console.

## Build (on the VPS)
Raise `versionCode` (and `versionName`) in `app/build.gradle.kts`, merge, then:
```bash
sudo -u marbbuild -H bash -euo pipefail -c 'source /etc/profile.d/android-sdk.sh
  cd /srv/marbingo-office-build && git checkout -q main && git pull -q --ff-only
  cd office && ./gradlew --no-daemon -q :app:lintRelease :app:bundleRelease && ls -l app/build/outputs/bundle/release/'
```
Upload `app-release.aab` in Play Console → Testing → Internal testing → Create new release. Don't build it while a field app release runs.
Open every new build on a real phone from internal testing before inviting anyone or promoting it: lint and the build did not catch
the launch crash in 1.0.1 and 1.0.2 (`ManageDataLauncherActivity` missing from the manifest). Never upload or promote those two.
