FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    FUSION_BIND=0.0.0.0 \
    PORT=8000

WORKDIR /app

COPY requirements-control-plane.txt /app/
RUN pip install --no-cache-dir -r requirements-control-plane.txt

COPY backend /app/backend
COPY contracts /app/contracts
COPY endpoint /app/endpoint
COPY scripts /app/scripts
COPY web /app/web
COPY README.md /app/

RUN mkdir -p /data/managed /app/workspace && chmod 700 /data

EXPOSE 8000

CMD ["python3", "backend/server.py"]
