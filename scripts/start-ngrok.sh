#!/bin/bash
# Sobe o tunel ngrok do Agita (dominio slicer-rebel-catering)
pkill -f "ngrok http --url=https://slicer-rebel-catering" 2>/dev/null
sleep 1
nohup ~/tools/ngrok/ngrok http --url=https://slicer-rebel-catering.ngrok-free.dev 3100 > ~/tools/ngrok/ngrok.log 2>&1 &
echo "ngrok Agita iniciado (PID )"
