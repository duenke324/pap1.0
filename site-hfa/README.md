# Site da HFA Corp

Site institucional da HFA Corp: integração de inteligência artificial nas empresas, automação, assistentes virtuais, websites e aplicações.

É uma página estática (HTML, CSS e JavaScript, sem dependências): basta abrir o `index.html` no browser ou publicar a pasta `site-hfa/` em qualquer alojamento (Netlify, Vercel, GitHub Pages, cPanel…).

## Ficheiros

| Ficheiro | Para quê |
| --- | --- |
| `index.html` | A página completa (estilos e código incluídos) |
| `assets/logo.svg` | Logótipo em vetor, para usar noutros sítios |
| `assets/logo-hfa-original.png` | Logótipo original |
| `assets/favicon.svg` | Ícone do separador do browser |

## O que alterar antes de publicar

- **Email**: no fim do `index.html`, muda a linha `const EMAIL_CONTACTO = "geral@hfacorp.pt";`. O email muda em todo o site.
- **Telefone**: procura `+351900000000` e `+351 900 000 000` e põe o número verdadeiro.
- **Morada**: procura `Onde estamos`.
- **Formulário**: hoje abre o programa de email do visitante com a mensagem já escrita. Para receber os pedidos sem isso, liga-o a um serviço como Formspree ou Netlify Forms.
