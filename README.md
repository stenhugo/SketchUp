# Inredning 3D

En lösenordsskyddad webbapp där du beskriver ett rum (med text, ett foto eller en skiss) och Claude bygger en 3D-modell av det. Sedan fortsätter du att be om ändringar ("gör soffan grå", "flytta fönstret 500 mm åt vänster") och Claude ändrar den befintliga modellen i stället för att börja om. Modellen visas direkt i webbläsaren och kan exporteras som `.dae` (Collada) för import i SketchUp.

## Så hänger det ihop

- **Webbsidan** (`public/`) ritar modellen med three.js i en stil som efterliknar SketchUps standardutseende: platta färger, svarta kanter, röd/grön/blå axel, Z uppåt och allt i millimeter. Det finns ett mätverktyg (klicka på två punkter, fäster mot hörn) och en lista över grupperna.
- **Servern** är en Cloudflare Worker (`src/worker.ts`). Den skyddar hela sidan med lösenord och skickar frågorna vidare till Claude. API-nyckeln finns bara på servern och syns aldrig i webbläsaren.
- **Modellen** är en JSON-beskrivning (väggar med fönster och dörrar, och grupper av lådor och cylindrar). Claude skriver om hela JSON:en vid varje ändring och får alltid den nuvarande modellen som utgångspunkt. Chatten och modellen sparas i webbläsaren (localStorage), med upp till 20 tidigare versioner för knappen Ångra.
- **Exporten** skriver en `.dae` med enheten millimeter och Z uppåt. Varje objekt blir en namngiven grupp i SketchUp, och varje del (sits, rygg, ben...) en namngiven undergrupp. Färgerna är enkla, matta material, så SketchUp visar samma sak som webbsidan.

## Kom igång (en gång)

Du behöver fyra GitHub secrets. Lägg till dem under **Settings → Secrets and variables → Actions → New repository secret** i det här repot:

| Secret | Vad det är | Var du hittar det |
|---|---|---|
| `SITE_PASSWORD` | Lösenordet till webbsidan | Välj själv |
| `ANTHROPIC_API_KEY` | Nyckel till Claude API (betalas per användning, inte Claude-prenumerationen) | [console.anthropic.com](https://console.anthropic.com) → API Keys. Lägg in lite kredit under Billing. |
| `CLOUDFLARE_API_TOKEN` | Låter GitHub publicera sidan | Gratis konto på [cloudflare.com](https://dash.cloudflare.com/sign-up) → My Profile → API Tokens → Create Token → mallen **Edit Cloudflare Workers** |
| `CLOUDFLARE_ACCOUNT_ID` | Ditt Cloudflare-konto | Cloudflare dashboard → Workers & Pages, står i högerkolumnen (Account ID) |

Gå sedan till fliken **Actions → Deploy → Run workflow**. När den är klar ligger sidan på `https://inredning-3d.<ditt-namn>.workers.dev` (adressen står i loggen för steget "Publicera till Cloudflare", och i Cloudflare under Workers & Pages).

Varje push till `main` publicerar automatiskt en ny version.

### Byta lösenord

Ändra `SITE_PASSWORD` under Settings → Secrets och kör **Actions → Deploy → Run workflow** igen. Alla som var inloggade med det gamla lösenordet loggas ut automatiskt.

## Inställningar

I `wrangler.jsonc` under `vars`:

- `CLAUDE_MODEL`: vilken Claude-modell som används. Standard är `claude-opus-5-5`. Vill du halvera kostnaden kan du byta till `claude-sonnet-5-5`.
- `CLAUDE_EFFORT` (valfri): `low`, `medium` (standard) eller `high`. Högre ger noggrannare modeller men tar längre tid och kostar mer.

## Importera i SketchUp

**Arkiv → Importera**, välj filtypen **COLLADA (*.dae)**. Under Alternativ: kryssa i **Sammanfoga koplanära ytor** (Merge coplanar faces). Måtten följer med i millimeter.

## Köra lokalt

```bash
npm install
cp .dev.vars.example .dev.vars   # fyll i lösenord och API-nyckel
npm run dev                      # http://localhost:8787
```

## Kända begränsningar i första versionen

- Möbler byggs av lådor och cylindrar, så de blir förenklade (som en enkel SketchUp-skiss, inte detaljerade modeller).
- Väggar med fönster och dörrar består av flera bitar, så i SketchUp syns skarvar runt öppningarna.
- Cylindrar har 24 segment som i SketchUp, men i SketchUp syns segmentens kanter efter import (de mjukas inte upp automatiskt).
- Bara en modell åt gången, sparad i den webbläsare du använder.
