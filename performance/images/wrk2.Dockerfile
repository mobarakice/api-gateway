# wrk2 (constant arrival rate, coordinated-omission corrected) for performance/. Pinned upstream commit.
#   docker build -f performance/images/wrk2.Dockerfile -t apigw-bench/wrk2:44a94c1-mono performance/images
#
# The bundled LuaJIT 2.0 builds but panics on start with current toolchains ("PANIC: unprotected error in call
# to Lua API (attempt to index a nil value)"), so the Makefile is patched to link Debian's LuaJIT 2.1 and to
# compile src/wrk.lua with its luajit. luaL_reg is the pre-5.1 name LuaJIT 2.1 no longer defines.
#
# wrk2-monotonic-clock.patch: upstream times requests and event-loop timers with gettimeofday(). In the Docker
# Desktop VM the wall clock is stepped during runs, a latency comes out negative, and wrk2 aborts in
# hdr_histogram.c ("bucket_index < h->bucket_count"). The patch switches both to CLOCK_MONOTONIC.
FROM debian:trixie-slim AS build
ARG WRK2_COMMIT=44a94c17d8e6a0bac8559b53da76848e430cb7a7
COPY wrk2-monotonic-clock.patch /tmp/
RUN apt-get update && apt-get install -y --no-install-recommends build-essential ca-certificates git \
      libssl-dev zlib1g-dev libluajit-5.1-dev luajit \
 && git clone https://github.com/giltene/wrk2.git /wrk2 && cd /wrk2 && git checkout "$WRK2_COMMIT" \
 && git apply /tmp/wrk2-monotonic-clock.patch \
 && sed -i \
      -e 's#^CFLAGS  := -std=c99 -Wall -O2 -D_REENTRANT#& -DluaL_reg=luaL_Reg#' \
      -e 's#^LDIR     = deps/luajit/src#LDIR     = /usr/include/luajit-2.1#' \
      -e 's#^LIBS    := -lluajit \$(LIBS)#LIBS    := -lluajit-5.1 $(LIBS)#' \
      -e 's#^LDFLAGS += -L\$(LDIR)##' \
      -e 's#^\$(OBJ): config.h Makefile \$(LDIR)/libluajit.a | \$(ODIR)#$(OBJ): config.h Makefile | $(ODIR)#' \
      -e 's#cd \$(LDIR) && ./luajit -b#luajit -b#' \
      Makefile \
 && make -j"$(nproc)" && cp wrk /usr/local/bin/wrk2

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends libssl3t64 zlib1g libluajit-5.1-2 ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /usr/local/bin/wrk2 /usr/local/bin/wrk2
ENTRYPOINT ["/usr/local/bin/wrk2"]
