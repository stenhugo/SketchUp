# Inredning 3D

Ett beställningssystem för 3D-modeller av rum. Kunden beskriver ett rum på webbplatsen (med text, foto eller skiss). Du får en notis i Discord, öppnar beställningen på adminsidan och klickar **Skicka till Claude**. En liten agent på din dator kör då Claude Code med din egen Claude-prenumeration, bygger modellen och laddar upp den. Du granskar resultatet i 3D, ber Claude om ändringar tills du är nöjd och klickar **Leverera**. Kunden ser sedan modellen på webbplatsen och kan ladda ner den som `.dae` för SketchUp.

Webbplatsen anropar aldrig Claude själv. Allt Claude-arbete sker på din dator, och bara när du har skickat iväg en beställning.

## Så hänger det ihop

```
Kund ──beställning──▶ Webbplats (Cloudflare) ──notis──▶ Discord
                          ▲    │
         resultat (JSON)  │    │  "Skicka till Claude" (adminsidan)
                          │    ▼
                Agent på din dator ──▶ claude -p (din prenumeration)
```

- **Kundsidan** (`/`): kunden loggar in med kundlösenordet, skickar beställningar och följer status (Mottagen, Under arbete, Levererad). När en modell är levererad visas den i 3D och kan laddas ner. Kunden kan skicka ändringsönskemål på samma beställning. Kunden ser aldrig dina instruktioner till Claude eller utkast som inte är levererade.
- **Adminsidan** (`/admin`): du loggar in med adminlösenordet på samma inloggningssida. Här ser du alla beställningar, kundens bilder, varje version Claude har gjort, och om agenten på din dator är igång.
- **Agenten** (`agent/agent.mjs`): frågar webbplatsen var 10:e sekund om det finns något du har skickat till Claude, kör `claude -p` och laddar upp svaret.
- **3D-vyn** efterliknar SketchUps standardutseende: platta färger, svarta kanter, röd/grön/blå axel, Z uppåt och allt i millimeter. Det finns ett mätverktyg (klicka på två punkter, fäster mot hörn).
- **Exporten** skriver en `.dae` med enheten millimeter och Z uppåt. Varje objekt blir en namngiven grupp i SketchUp och varje del (sits, rygg, ben...) en namngiven undergrupp.
- **Lagring**: beställningar, bilder och versioner sparas i en Cloudflare Durable Object med inbyggd SQLite. Den skapas automatiskt vid första deploy. Ingen databas behöver sättas upp.

## Kom igång

### 1. GitHub secrets

Lägg till dessa under **Settings → Secrets and variables → Actions → New repository secret** i det här repot:

| Secret | Vad det är | Var du hittar det |
|---|---|---|
| `SITE_PASSWORD` | Kundens lösenord till webbplatsen | Välj själv |
| `ADMIN_PASSWORD` | Ditt lösenord till adminsidan (måste skilja sig från kundens) | Välj själv |
| `AGENT_TOKEN` | Hemlig nyckel som agenten på din dator använder | Hitta på en lång slumpmässig sträng, t.ex. från en lösenordsgenerator |
| `DISCORD_WEBHOOK_URL` | Var notiserna ska skickas (valfri) | I Discord: Serverinställningar → Integrationer → Webhooks → Ny webhook → välj kanal → Kopiera webhook-URL |
| `CLOUDFLARE_API_TOKEN` | Låter GitHub publicera webbplatsen | Gratis konto på [cloudflare.com](https://dash.cloudflare.com/sign-up) → My Profile → API Tokens → Create Token → mallen **Edit Cloudflare Workers** |
| `CLOUDFLARE_ACCOUNT_ID` | Ditt Cloudflare-konto | Cloudflare dashboard → Workers & Pages, står i högerkolumnen (Account ID) |

Gå sedan till **Actions → Deploy → Run workflow**. När den är klar ligger webbplatsen på `https://inredning-3d.<ditt-namn>.workers.dev`. Adressen står i loggen för steget "Publicera till Cloudflare" och i Cloudflare under Workers & Pages.

Varje push till `main` publicerar automatiskt en ny version. Har du ändrat ett secret (t.ex. bytt lösenord) kör du **Run workflow** igen. Alla som var inloggade med ett gammalt lösenord loggas då ut automatiskt.

### 2. Agenten på din dator

Du behöver [Node.js](https://nodejs.org) (version 18 eller senare) och [Claude Code](https://claude.com/claude-code), inloggat med ditt Claude-konto (kör `claude` en gång och logga in).

```bash
git clone https://github.com/stenhugo/inredning-3d.git
cd inredning-3d
cp agent/.env.example agent/.env    # fyll i SITE_URL och AGENT_TOKEN
node agent/agent.mjs
```

Låt fönstret vara öppet medan du arbetar med beställningar. På adminsidan syns en grön prick när agenten är igång. Agenten tar bort `ANTHROPIC_API_KEY` innan den startar Claude Code, så att det alltid är din prenumeration som används och inte API:t.

Varje modell som agenten tar emot sparas också som JSON i `agent/output/`.

## Arbetsflödet

1. Kunden skickar en beställning. Du får en Discord-notis med en länk.
2. Öppna länken (adminsidan), läs beställningen och klicka **Skicka till Claude**. Du kan skriva en egen instruktion först.
3. Agenten kör Claude Code. Efter en till några minuter får du en ny notis om att modellen är klar.
4. Granska modellen i 3D-vyn. Vill du ändra något skriver du en instruktion ("gör soffan 20 cm längre") och klickar **Skicka ändring till Claude**. Varje svar blir en ny version som du kan välja i listan.
5. Välj den version du är nöjd med, skriv eventuellt ett meddelande till kunden och klicka **Leverera vald version**.
6. Kunden ser modellen och kan ladda ner `.dae`. Skickar kunden ett ändringsönskemål får du en ny notis och beställningen blir **Ny** igen.

Om något fastnar i "I kö till Claude" (t.ex. för att agenten inte är igång) kan du klicka **Avbryt**. Ett jobb som har stått i "Claude arbetar" i mer än 20 minuter läggs automatiskt tillbaka i kön.

## Importera i SketchUp

**Arkiv → Importera**, välj filtypen **COLLADA (*.dae)**. Under Alternativ: kryssa i **Sammanfoga koplanära ytor** (Merge coplanar faces). Måtten följer med i millimeter.

## Köra webbplatsen lokalt

```bash
npm install
cp .dev.vars.example .dev.vars      # fyll i lösenord och agentnyckel
npm run dev                         # http://localhost:8787
SITE_URL=http://localhost:8787 AGENT_TOKEN=... node agent/agent.mjs
```

## Kända begränsningar

- Möbler byggs av lådor och cylindrar, så de blir förenklade (som en enkel SketchUp-skiss, inte detaljerade modeller).
- Väggar med fönster och dörrar består av flera bitar, så i SketchUp syns skarvar runt öppningarna.
- Cylindrar har 24 segment som i SketchUp, men i SketchUp syns segmentens kanter efter import.
- Det finns ett kundlösenord, så alla som har det ser samma beställningar. Det passar för en kund i taget.
- Kunden får ingen notis när modellen är levererad. Det syns på webbplatsen nästa gång kunden tittar.
