#!/usr/bin/env python3
"""Add a first-class "freepi" provider to the bundled app.

LearnHarness drives @earendil-works/pi-ai, whose provider registry has no
freepi (Freepi ships in its own CLI build instead). So: register the provider
in pi-ai, then add the row the app's own key table needs to render it.

Everything is marker-based and fails the build if a marker disappears, so an
upstream bump breaks loudly instead of silently shipping an unpatched app.
"""

import json
import os
import sys

ROOT = sys.argv[1]
CATALOG = sys.argv[2]

STANDALONE = os.path.join(ROOT, "resources/server/standalone")
PIAI = os.path.join(STANDALONE, "node_modules/@earendil-works/pi-ai/dist")
NEXT = os.path.join(STANDALONE, ".next")

# the app's BYOK table: {id, envVar, label} rows, duplicated into each route
# bundle that imports it
TABLE_ANCHOR = '{id:"opencode-go",envVar:"OPENCODE_API_KEY"'
TABLE_ROW = '{id:"freepi",envVar:"FREEPI_API_KEY",label:"FreePi"},'


def read(path):
    with open(path) as f:
        return f.read()


def write(path, text):
    with open(path, "w") as f:
        f.write(text)


def edit(path, old, new, count=1):
    text = read(path)
    found = text.count(old)
    if found != count:
        sys.exit(f"patch: {path}: expected {count} of {old!r}, found {found}")
    write(path, text.replace(old, new))


def main():
    models = json.load(open(CATALOG))

    # 1. model catalog for the provider, in pi-ai's generated-data shape
    grouped = {}
    for model in models:
        grouped[f"chat:{model['id']}"] = model
    write(
        os.path.join(PIAI, "providers/data/freepi.json"),
        json.dumps({"openai-completions": grouped}, indent=1) + "\n",
    )

    # 2. flatten wrapper, mirroring the other generated providers
    write(
        os.path.join(PIAI, "providers/freepi.models.js"),
        "\n".join(
            [
                'import values from "./data/freepi.json" with { type: "json" };',
                'import { flattenChatModelCatalog, flattenClassifierModelCatalog, flattenImageModelCatalog } from "../model-catalog.js";',
                'export const FREEPI_MODELS = flattenChatModelCatalog("freepi", values);',
                'export const FREEPI_IMAGE_MODELS = flattenImageModelCatalog("freepi", values);',
                'export const FREEPI_CLASSIFIER_MODELS = flattenClassifierModelCatalog("freepi", values);',
                "",
            ]
        ),
    )

    # 3. the provider itself: OpenAI-compatible, key from FREEPI_API_KEY
    write(
        os.path.join(PIAI, "providers/freepi.js"),
        "\n".join(
            [
                'import { openAICompletionsApi } from "../api/openai-completions.lazy.js";',
                'import { envApiKeyAuth } from "../auth/helpers.js";',
                'import { createProvider } from "../models.js";',
                'import { FREEPI_MODELS } from "./freepi.models.js";',
                "export function freepiProvider() {",
                "    return createProvider({",
                '        id: "freepi",',
                '        name: "FreePi",',
                '        baseUrl: "https://api.freepi.ai/v1",',
                '        auth: { apiKey: envApiKeyAuth("FreePi API key", ["FREEPI_API_KEY"]) },',
                "        models: Object.values(FREEPI_MODELS),",
                "        api: openAICompletionsApi(),",
                "    });",
                "}",
                "",
            ]
        ),
    )

    # 4. register it as a builtin provider
    edit(
        os.path.join(PIAI, "providers/all.js"),
        'import { deepseekProvider } from "./deepseek.js";\n',
        'import { deepseekProvider } from "./deepseek.js";\nimport { freepiProvider } from "./freepi.js";\n',
    )
    edit(
        os.path.join(PIAI, "providers/all.js"),
        "        deepseekProvider(),\n",
        "        deepseekProvider(),\n        freepiProvider(),\n",
    )

    # 5. and in the generated catalog, which is what getBuiltinProviders()
    #    enumerates and what the model picker reads
    edit(
        os.path.join(PIAI, "models.generated.js"),
        'import { DEEPSEEK_CLASSIFIER_MODELS, DEEPSEEK_IMAGE_MODELS, DEEPSEEK_MODELS } from "./providers/deepseek.models.js";\n',
        'import { DEEPSEEK_CLASSIFIER_MODELS, DEEPSEEK_IMAGE_MODELS, DEEPSEEK_MODELS } from "./providers/deepseek.models.js";\n'
        'import { FREEPI_CLASSIFIER_MODELS, FREEPI_IMAGE_MODELS, FREEPI_MODELS } from "./providers/freepi.models.js";\n',
    )
    edit(
        os.path.join(PIAI, "models.generated.js"),
        '    "deepseek": DEEPSEEK_MODELS,\n',
        '    "deepseek": DEEPSEEK_MODELS,\n    "freepi": FREEPI_MODELS,\n',
    )

    # 6. env var -> provider mapping used for key discovery
    edit(
        os.path.join(PIAI, "env-api-keys.js"),
        '        deepseek: "DEEPSEEK_API_KEY",\n',
        '        deepseek: "DEEPSEEK_API_KEY",\n        freepi: "FREEPI_API_KEY",\n',
    )

    # 7. the app's own key/BYOK table so FreePi shows up in the UI
    patched = 0
    for base, _, files in os.walk(NEXT):
        for name in files:
            if not name.endswith(".js"):
                continue
            path = os.path.join(base, name)
            text = read(path)
            if TABLE_ANCHOR not in text:
                continue
            if "freepi" in text:
                continue
            edit(path, TABLE_ANCHOR, TABLE_ROW + TABLE_ANCHOR)
            patched += 1
    if patched == 0:
        sys.exit("patch: provider table not found in any .next bundle")
    print(f"patch: freepi provider added ({patched} bundles)")


if __name__ == "__main__":
    main()
