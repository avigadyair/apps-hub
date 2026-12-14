# ניהול האפליקציות

לוח ניהול לכל האפליקציות: נתוני שימוש, חסימה (כללית / ללקוח / למכשיר), גישה בתשלום לפי תוקף, הרשאות, קודים, קישורים לאתר ולקובץ ה-APK.

- **הלוח:** https://avigadyair.github.io/apps-hub/
- `hub.js` – שורה אחת שכל אפליקציה טוענת: מדווחת כניסות/התקנות, בודקת חסימה ותוקף ומחזירה הרשאות.
  `<script src="https://avigadyair.github.io/apps-hub/hub.js" data-app="מזהה" defer></script>`
- `server/hub/index.ts` – השרת (Supabase Edge Function בשם `hub`, בפרויקט shaarei-ahava, טבלאות `hub_*`).
- הורדת APK שנספרת: `https://kymvnwxvooouwtfsvrue.supabase.co/functions/v1/hub/dl/<מזהה>`
