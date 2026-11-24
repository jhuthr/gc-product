FROM python:3.14-slim

ENV PYTHONUNBUFFERED=1
WORKDIR /app

# nodejs and npm: Diagrams' syntax check runs Mermaid's parser in Node.
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential libpq-dev nodejs npm \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt backend/requirements.txt
# requirements.txt installs each app's backend package (`-e ./apps/<name>/backend`),
# and with it the app's dependencies.
COPY apps/ apps/
COPY packages/ packages/
RUN pip install --no-cache-dir -r backend/requirements.txt \
    && npm ci --omit=dev --prefix apps/diagrams/checker && npm cache clean --force

# Root context: backend/ (the Django tree) plus apps/*/backend/ (app
# packages Django imports) - not react_frontend/ or apps/*/react_frontend/,
# but those are harmless to have in the image (docker-compose.yml's build
# context is the whole project root; see its comment).
COPY . /app

# Runs as a real unprivileged user rather than root - nothing here needs
# elevated privileges once dependencies are installed.
RUN useradd --create-home --uid 1000 appuser && chown -R appuser:appuser /app
USER appuser

CMD ["graphcore", "run"]
