# The browser's half, the server, and an image with only those two, OpenSSL and the C library in it.
FROM node:24-bookworm-slim AS client
WORKDIR /client
COPY client/package.json client/package-lock.json client/tsconfig.json client/build.mjs ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY client/src ./src
RUN node build.mjs

FROM debian:trixie-slim AS server
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends clang lld curl ca-certificates git libc6-dev libssl3t64 >/dev/null
RUN curl -fsSL https://raw.githubusercontent.com/anomalyco/blood/v0.0.28/tools/install/install.sh -o /install.sh && sh /install.sh --version 0.0.28
ENV PATH=/root/.blood/bin:$PATH
# For any 64-bit processor of its kind, such as a Raspberry Pi's, and not only the one that builds it.
ENV BLOOD_CPU=generic
WORKDIR /server
COPY server/package.blood server/package.lock ./
RUN blood pkg fetch
COPY server/src ./src
RUN blood build artery.main -o /artery && strip /artery

# This one has OpenSSL 3 in it, which the crypto package looks for when it starts.
FROM gcr.io/distroless/cc-debian13:nonroot
COPY --from=server /artery /app/artery
COPY --from=client /client/dist/artery.js /client/dist/artery.d.ts /app/
EXPOSE 7880 7881 7882/udp 7882/tcp
ENTRYPOINT ["/app/artery"]
