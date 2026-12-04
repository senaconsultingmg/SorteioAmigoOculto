# Sorteio de Amigo Oculto

- `public/index.html`: aplicativo.
- `api/db.js`: função da Vercel que acessa o banco e confere permissões.

## Configuração
1. No MockAPI, crie um recurso (ex.: `amigo`) com o schema contendo apenas `id` (e, se quiser, `key` e `value` do tipo String). Sem dados gerados.
2. Na Vercel, defina a variável de ambiente `MOCKAPI_URL` com o endereço completo desse recurso.
3. Faça um novo deploy.

O MockAPI é uma ferramenta de protótipo, sem autenticação própria: não publique o endereço dele.
