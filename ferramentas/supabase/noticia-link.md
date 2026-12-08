Função `noticia-link` (Supabase Edge Function): recebe um link colado por alguém da equipe (post do LinkedIn, lnkd.in ou qualquer site),
lê só as metatags públicas da página (título, autor, data, link canônico) e grava em `noticias`. Só membros da equipe podem chamar.
