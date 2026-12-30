// ┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓
// ┃ ██████ ██████ ██████       █      █      █      █      █ █▄  ▀███ █       ┃
// ┃ ▄▄▄▄▄█ █▄▄▄▄▄ ▄▄▄▄▄█  ▀▀▀▀▀█▀▀▀▀▀ █ ▀▀▀▀▀█ ████████▌▐███ ███▄  ▀█ █ ▀▀▀▀▀ ┃
// ┃ █▀▀▀▀▀ █▀▀▀▀▀ █▀██▀▀ ▄▄▄▄▄ █ ▄▄▄▄▄█ ▄▄▄▄▄█ ████████▌▐███ █████▄   █ ▄▄▄▄▄ ┃
// ┃ █      ██████ █  ▀█▄       █ ██████      █      ███▌▐███ ███████▄ █       ┃
// ┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫
// ┃ Copyright (c) 2017, the Perspective Authors.                              ┃
// ┃ ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ ┃
// ┃ This file is part of the Perspective library, distributed under the terms ┃
// ┃ of the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). ┃
// ┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛

// Builds the pinned python dependencies which publish no `win_arm64` wheel,
// using the `python` on the `PATH`. Requires an ARM64 MSVC environment, cmake,
// ninja, git and cargo.
//
// Usage: node tools/scripts/build_win_arm64_wheels.mjs <wheel dir>

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { getWorkspaceRoot } from "./workspace.mjs";

if (process.platform !== "win32" || process.arch !== "arm64") {
    throw new Error("Only supported on Windows ARM64");
}

if (!process.argv[2]) {
    throw new Error("Usage: build_win_arm64_wheels.mjs <wheel dir>");
}

const wheel_dir = path.resolve(process.argv[2]);
const requirements = fs
    .readFileSync(
        path.join(
            getWorkspaceRoot(),
            "rust/perspective-python/requirements.txt",
        ),
        { encoding: "utf-8" },
    )
    .split(/\r?\n/);

// Prefers the `platform_machine == "ARM64"` pin, where there is one.
function pinned(name) {
    const pins = requirements.filter((x) => x.startsWith(`${name}==`));
    const pin = pins.find((x) => x.includes(`== "ARM64"`)) ?? pins[0];
    if (!pin) {
        throw new Error(`No pinned version of ${name} in requirements.txt`);
    }

    return pin.split(";")[0].split("==")[1].trim();
}

function run(cmd, args, env = {}) {
    console.log(`$ ${cmd} ${args.join(" ")}`);
    execFileSync(cmd, args, {
        stdio: "inherit",
        env: { ...process.env, ...env },
    });
}

const work_dir = fs.mkdtempSync(path.join(os.tmpdir(), "psp-wheels-"));

// Compile against the numpy that will be installed. pip >= 25.3 only reads
// `PIP_BUILD_CONSTRAINT` for isolated builds, older pip only `PIP_CONSTRAINT`.
const constraint = path.join(work_dir, "constraints.txt");
fs.writeFileSync(constraint, `numpy==${pinned("numpy")}\n`);
const pip_env = {
    PIP_CONSTRAINT: constraint,
    PIP_BUILD_CONSTRAINT: constraint,
};

function pip_wheel(args, env = {}) {
    run(
        "python",
        ["-m", "pip", "wheel", "--no-deps", "-w", wheel_dir, ...args],
        { ...pip_env, ...env },
    );
}

function build_pyarrow(version) {
    const src = path.join(work_dir, "arrow");
    const build = path.join(work_dir, "arrow-build");
    const install = path.join(work_dir, "arrow-install");
    run("git", [
        "-c",
        "core.longpaths=true",
        "clone",
        "--quiet",
        "--depth=1",
        `--branch=apache-arrow-${version}`,
        "https://github.com/apache/arrow.git",
        src,
    ]);

    // `SIMD_LEVEL=NONE` for the same reason as `FindInstallDependency.cmake`.
    run("cmake", [
        "-S",
        path.join(src, "cpp"),
        "-B",
        build,
        "-GNinja",
        "-DCMAKE_BUILD_TYPE=Release",
        `-DCMAKE_INSTALL_PREFIX=${install}`,
        "-DARROW_DEPENDENCY_SOURCE=BUNDLED",
        "-DARROW_SIMD_LEVEL=NONE",
        "-DARROW_RUNTIME_SIMD_LEVEL=NONE",
        "-DARROW_BUILD_STATIC=OFF",
        "-DARROW_BUILD_SHARED=ON",
        "-DARROW_ACERO=ON",
        "-DARROW_COMPUTE=ON",
        "-DARROW_CSV=ON",
        "-DARROW_DATASET=ON",
        "-DARROW_FILESYSTEM=ON",
        "-DARROW_JSON=ON",
        "-DARROW_WITH_LZ4=ON",
        "-DARROW_WITH_ZSTD=ON",
        "-DARROW_MIMALLOC=OFF",
    ]);

    run("cmake", ["--build", build, "--target", "install", "--parallel"]);
    pip_wheel([path.join(src, "python")], {
        ARROW_HOME: install,
        CMAKE_PREFIX_PATH: install,
        PYARROW_CMAKE_GENERATOR: "Ninja",
        PYARROW_BUNDLE_ARROW_CPP: "1",
        PYARROW_WITH_ACERO: "1",
        PYARROW_WITH_DATASET: "1",
        SETUPTOOLS_SCM_PRETEND_VERSION: version,
    });
}

const BUILDERS = {
    pandas: (version) =>
        pip_wheel(["--no-binary=pandas", `pandas==${version}`]),
    // `robyn` has no sdist on PyPI either.
    robyn: (version) =>
        pip_wheel([`git+https://github.com/sparckles/Robyn.git@v${version}`]),
    pyarrow: build_pyarrow,
};

fs.mkdirSync(wheel_dir, { recursive: true });
try {
    for (const [name, build] of Object.entries(BUILDERS)) {
        const version = pinned(name);
        const prefix = `${name}-${version}-`;
        if (fs.readdirSync(wheel_dir).some((x) => x.startsWith(prefix))) {
            console.log(`Using cached ${name} ${version}`);
        } else {
            build(version);
        }
    }
} finally {
    fs.rmSync(work_dir, { recursive: true, force: true, maxRetries: 5 });
}
