# ---- build the React frontend
FROM node:24-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN node node_modules/vite/bin/vite.js build


# ---- API + worker image
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app/backend
COPY backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ .
COPY --from=web /web/dist /app/frontend/dist
RUN useradd --create-home portal && mkdir -p /app/backend/data && chown -R portal /app/backend/data
USER portal
EXPOSE 8000
CMD ["sh", "-c", "alembic upgrade head && python -m app.bootstrap && { python -m app.worker & exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips=*; }"]
