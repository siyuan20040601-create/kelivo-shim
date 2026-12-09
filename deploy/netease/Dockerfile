FROM python:3.12-slim
WORKDIR /app
COPY upstream/ /app/upstream/
COPY basic.py /app/basic.py
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 MCP_PORT=3456
CMD ["python3", "/app/basic.py"]
