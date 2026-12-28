# Gerador de artes e stories

Este repositório só gera as peças das notícias: arte do feed (1080×1350), arte do story (1080×1920) e story em vídeo de 12 segundos, com encerramento e trilha própria do sistema (H.264 com áudio AAC).

O sistema chama o GitHub quando há algo na fila. Sem essa chamada, a fila só é conferida no agendamento do GitHub, que pode levar horas. Ele abre um Chrome na página de desenho do sistema, gera os arquivos e devolve.

Não há senhas nem dados de clientes aqui, e os registros da execução não mostram o conteúdo das notícias.

- `RENDER_KEY`: em *Settings → Secrets and variables → Actions → Secrets*. É a mesma do Worker.
- `SITE_URL`: na mesma tela, aba *Variables*. Ao trocar o domínio, mude aqui.
