#!/usr/bin/env python3
"""
Подключение FCM к сгенерированному Android-проекту (v3.22).

Каталог `android/` создаётся заново на каждой сборке (`npx cap add android`),
поэтому плагин Google Services нельзя «один раз поправить руками» — это делается
скриптом поверх свежего шаблона.

Правило простое: **нет `android/app/google-services.json` — нет FCM**. Скрипт
ничего не ломает и завершается успешно, сборка идёт как раньше (без push в APK).
Файл появляется только если владелец добавил секрет `GOOGLE_SERVICES_JSON`
(скачивается из консоли Firebase).

Что делает при наличии файла:
  1. в корневой `android/build.gradle` добавляет classpath
     `com.google.gms:google-services` (если его там нет);
  2. в `android/app/build.gradle` добавляет `apply plugin: 'com.google.gms.google-services'`.

Использование:
    python3 scripts/patch-android-fcm.py android
"""
import re
import sys
from pathlib import Path

GOOGLE_SERVICES_VERSION = "4.4.2"


def patch_root_build_gradle(path: Path) -> bool:
    source = path.read_text(encoding="utf-8")
    if "com.google.gms:google-services" in source:
        print("[fcm] корневой build.gradle: classpath уже есть")
        return True

    anchor = re.search(r"^([ \t]*)classpath\s+['\"]com\.android\.tools\.build:gradle[^'\"]*['\"]", source, re.MULTILINE)
    if not anchor:
        print("[fcm] ВНИМАНИЕ: не нашли classpath AGP в корневом build.gradle — плагин не добавлен")
        return False

    indent = anchor.group(1)
    insert_at = anchor.end()
    line = f"\n{indent}classpath 'com.google.gms:google-services:{GOOGLE_SERVICES_VERSION}'"
    source = source[:insert_at] + line + source[insert_at:]
    path.write_text(source, encoding="utf-8")
    print(f"[fcm] корневой build.gradle: добавлен google-services {GOOGLE_SERVICES_VERSION}")
    return True


def patch_app_build_gradle(path: Path) -> bool:
    source = path.read_text(encoding="utf-8")
    if "com.google.gms.google-services" in source:
        print("[fcm] app/build.gradle: плагин уже применён")
        return True
    if not source.endswith("\n"):
        source += "\n"
    source += "\n// FCM (v3.22): включается только при наличии app/google-services.json\napply plugin: 'com.google.gms.google-services'\n"
    path.write_text(source, encoding="utf-8")
    print("[fcm] app/build.gradle: плагин google-services применён")
    return True


def main() -> None:
    android_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "android")
    if not android_dir.exists():
        sys.exit(f"[fcm] нет каталога {android_dir}: сначала выполните npx cap add android")

    google_services = android_dir / "app" / "google-services.json"
    if not google_services.exists():
        print("[fcm] google-services.json отсутствует — FCM в APK выключен (это допустимо)")
        return

    root_gradle = android_dir / "build.gradle"
    app_gradle = android_dir / "app" / "build.gradle"
    for path in (root_gradle, app_gradle):
        if not path.exists():
            sys.exit(f"[fcm] нет файла {path} — шаблон Capacitor изменился?")

    ok_root = patch_root_build_gradle(root_gradle)
    ok_app = patch_app_build_gradle(app_gradle)
    if ok_root and ok_app:
        print("[fcm] FCM включён: плагин Google Services применён")
    else:
        print("[fcm] ВНИМАНИЕ: плагин применён частично, FCM может не работать")


if __name__ == "__main__":
    main()
