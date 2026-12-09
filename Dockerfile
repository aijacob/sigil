# sigil in a container: for CI runners and headless servers.
# Build:  docker build -t sigil .
# Use:    docker run --rm -it -v "$PWD":/work -e ANTHROPIC_API_KEY sigil run "your goal"
FROM node:22-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ARG CLAUDE_CODE_VERSION=latest
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} && npm cache clean --force

WORKDIR /opt/sigil
COPY package.json README.md LICENSE ./
COPY bin ./bin
COPY src ./src
COPY recipes ./recipes
COPY bench ./bench
COPY plugin ./plugin
RUN npm install -g /opt/sigil --ignore-scripts && npm cache clean --force

USER node
RUN git config --global --add safe.directory '*'
WORKDIR /work
ENTRYPOINT ["sigil"]
CMD ["help"]
