#!/usr/bin/env python3
"""
Патч сгенерированного Capacitor-проекта под release-сборку (v3.18).

Почему скрипт, а не ручная правка: каталог `android/` не хранится в git —
он создаётся заново командой `npx cap add android` на каждой сборке. Значит,
подпись и версия должны накладываться поверх свежего шаблона, детерминированно.

Что делает:
  1. versionCode  — из переменной VERSION_CODE (номер прогона CI);
  2. versionName  — из VERSION_NAME (версия приложения);
  3. signingConfigs.release — читает путь к keystore и пароли из
     gradle.properties (OPCIYA_STORE_FILE / OPCIYA_STORE_PASSWORD /
     OPCIYA_KEY_ALIAS / OPCIYA_KEY_PASSWORD). Секретов в самом build.gradle нет;
  4. buildTypes.release получает signingConfig signingConfigs.release.

Переменные окружения: VERSION_CODE, VERSION_NAME.
Идемпотентен: повторный запуск не дублирует блоки (проверяет наличие signingConfigs).
"""
import os
import re
import sys
from pathlib import Path

SIGNING_BLOCK = """    signingConfigs {
        release {
            // Явный тип: keystore может быть создан openssl/keytool (PKCS12)
            storeType "PKCS12"
            storeFile file(project.property("OPCIYA_STORE_FILE"))
            storePassword project.property("OPCIYA_STORE_PASSWORD")
            keyAlias project.property("OPCIYA_KEY_ALIAS")
            keyPassword project.property("OPCIYA_KEY_PASSWORD")
        }
    }
"""


def patch(path: Path, version_code: str, version_name: str) -> None:
    source = path.read_text(encoding="utf-8")
    original = source

    if not re.search(r"versionCode\s+\d+", source):
        sys.exit(f"{path}: не найден versionCode — шаблон Capacitor изменился?")
    source = re.sub(r"versionCode\s+\d+", f"versionCode {version_code}", source, count=1)

    if not re.search(r'versionName\s+"[^"]*"', source):
        sys.exit(f'{path}: не найден versionName — шаблон Capacitor изменился?')
    source = re.sub(r'versionName\s+"[^"]*"', f'versionName "{version_name}"', source, count=1)

    if "signingConfigs" in source:
        print("[patch] signingConfigs уже есть — оставляем как есть")
    else:
        if "    buildTypes {" not in source:
            sys.exit(f"{path}: не найден блок buildTypes")
        source = source.replace("    buildTypes {", SIGNING_BLOCK + "    buildTypes {", 1)

    # Внутри buildTypes → release добавляем ссылку на конфиг подписи.
    build_types_at = source.find("    buildTypes {")
    release_at = source.find("release {", build_types_at)
    if release_at == -1:
        sys.exit(f"{path}: в buildTypes нет release")
    if "signingConfig signingConfigs.release" not in source:
        insert_at = source.find("\n", release_at) + 1
        source = source[:insert_at] + "            signingConfig signingConfigs.release\n" + source[insert_at:]

    if source == original:
        path.write_text(source, encoding="utf-8")
        return
    path.write_text(source, encoding="utf-8")


def main() -> None:
    version_code = os.environ.get("VERSION_CODE", "").strip()
    version_name = os.environ.get("VERSION_NAME", "").strip()
    if not version_code.isdigit():
        sys.exit("VERSION_CODE должен быть числом (например, номер прогона CI)")
    if not version_name:
        sys.exit("VERSION_NAME не задан")

    target = Path(sys.argv[1] if len(sys.argv) > 1 else "android/app/build.gradle")
    if not target.exists():
        sys.exit(f"нет файла {target}: сначала выполните npx cap add android")
    patch(target, version_code, version_name)
    print(f"[patch] {target}: versionCode {version_code}, versionName {version_name}, подпись release")


if __name__ == "__main__":
    main()
