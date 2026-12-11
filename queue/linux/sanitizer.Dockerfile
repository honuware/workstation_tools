# The sanitizer gates' image (plan 6b.5, 6d.1): the honuware build image (gcc 14, CMake, Conan)
# plus clang 19 with its sanitizer and libFuzzer runtimes, from apt.llvm.org.
#
# The Conan packages in the shared honuware-conan2 volume were built by gcc 14, so clang
# compiles our code against gcc 14's libstdc++ (sanitizer_gate.sh passes --gcc-install-dir):
# one standard library for everything in the program.
#
# gate.ps1 builds it before each sanitizer gate; Docker's cache makes that instant after the
# first time.
FROM honuware_build:latest

RUN set -eux; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends gnupg; \
    curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key | gpg --dearmor -o /usr/share/keyrings/llvm.gpg; \
    echo "deb [signed-by=/usr/share/keyrings/llvm.gpg] http://apt.llvm.org/bookworm/ llvm-toolchain-bookworm-19 main" \
        > /etc/apt/sources.list.d/llvm.list; \
    apt-get update -qq; \
    apt-get install -y -qq --no-install-recommends clang-19 libclang-rt-19-dev lld-19 llvm-19; \
    rm -rf /var/lib/apt/lists/*; \
    clang++-19 --version
