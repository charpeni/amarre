#!/bin/sh
# Build CPU-only native commands. No model weights are fetched here.
set -eu
destination=${1:?Pass the engine bin directory}
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$destination"
build_engine() {
  project=$1 tag=$2 hash=$3 target=$4
  curl --fail --location --retry 2 --silent --show-error "https://codeload.github.com/ggml-org/$project/tar.gz/refs/tags/$tag" -o "$scratch/source.tgz"
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$scratch/source.tgz")
  else
    actual=$(shasum -a 256 "$scratch/source.tgz")
  fi
  [ "${actual%% *}" = "$hash" ] || { echo "Invalid $project source checksum" >&2; exit 1; }
  mkdir "$scratch/$project"
  tar -xzf "$scratch/source.tgz" --strip-components=1 -C "$scratch/$project"
  cmake -S "$scratch/$project" -B "$scratch/$project/build" -DCMAKE_BUILD_TYPE=Release \
    -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_AVX=OFF -DGGML_AVX2=OFF \
    -DGGML_FMA=OFF -DGGML_F16C=OFF -DGGML_BMI2=OFF -DGGML_METAL=OFF \
    -DLLAMA_CURL=OFF -DLLAMA_BUILD_TESTS=OFF -DWHISPER_BUILD_TESTS=OFF
  cmake --build "$scratch/$project/build" --config Release --target "$target" --parallel "${CMAKE_BUILD_PARALLEL_LEVEL:-2}"
  install -m 755 "$scratch/$project/build/bin/$target" "$destination/$target"
}
build_engine llama.cpp b5046 694c69e7975a5950797e068d896c1fbafc45269c03164a64ae49754273eb5e4d llama-cli
build_engine whisper.cpp v1.7.5 2fda42b57b7b8427d724551bd041616d85401fb9382e42b0349132a28920a34f whisper-cli

