# syntax=docker/dockerfile:1
# Reel Rank API
FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /app
COPY api/requirements.txt api/requirements.txt
# optional extra CA (only for networks that intercept TLS): docker build --secret id=extra_ca,src=ca.crt …
RUN --mount=type=secret,id=extra_ca,required=false \
    if [ -f /run/secrets/extra_ca ]; then export PIP_CERT=/run/secrets/extra_ca; fi; \
    pip install -r api/requirements.txt
COPY api api
COPY model model
COPY pipelines pipelines
RUN mkdir -p /app/data
ENV DATABASE_URL=sqlite:////app/data/reelrank.db
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health')"
CMD ["uvicorn", "api.app.asgi:app", "--host", "0.0.0.0", "--port", "8000"]
