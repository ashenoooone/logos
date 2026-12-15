# LOGOS · Sprint Review 01–02 (Slidev)

```sh
cd demo
pnpm install
pnpm dev      # http://localhost:3030, презентер-режим с заметками: /presenter
pnpm build    # статическая сборка в dist/
```

Экспорт в PDF/PNG (`pnpm export`) требует Chromium для Playwright: `pnpm exec playwright install chromium`.

- `slides.md` — проект и заказчик, план из 16 историй, изменения после первого демо, по восемь историй каждого спринта и заметки докладчика (`<!-- ... -->` в конце слайда, `[клик]` — где листать).
- `sprint-01.md` — первое демо. Запуск из `demo/` командой `pnpm exec slidev sprint-01.md`.
- `style.css` — цвета и формы из `frontend/src/app/config/theme.ts` и `global.css`.
- `components/Story.vue` — слайд пользовательской истории.
- `public/mockups/` — макеты YouGile для второго спринта и первого демо.
- `public/screens/` — реальные скриншоты приложения для обоих спринтов.

## GitHub Pages

[Презентация](https://ashenoooone.github.io/logos/) обновляется через GitHub Actions при пуше в `main` с изменениями в `demo/`, `frontend/.nvmrc` или `.github/workflows/pages.yml`. Для ручной публикации выберите в Actions «Publish Slidev to GitHub Pages» → Run workflow → `main`.

Локальная сборка для Pages из `demo/` — `pnpm build --base /logos/`.
