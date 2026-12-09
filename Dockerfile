# sigil in a container: for CI runners and headless servers.
# Build:  docker build -t sigil .
# Use:    docker run --rm -it -v "$PWD":/work -e ANTHROPIC_API_KEY sigil run "your goal"
FROM node:22-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=2.1.337
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force

WORKDIR /opt/sigil
COPY package.json README.md LICENSE ./
COPY bin ./bin
COPY src ./src
COPY recipes ./recipes
COPY bench ./bench
COPY plugin ./plugin
# sigil has no runtime dependencies, so linking the entry point is the whole install.
RUN chmod +x /opt/sigil/bin/sigil.js && ln -s /opt/sigil/bin/sigil.js /usr/local/bin/sigil

USER node
RUN git config --global --add safe.directory '*'
WORKDIR /work
ENTRYPOINT ["sigil"]
CMD ["help"]
