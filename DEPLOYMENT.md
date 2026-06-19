# Production Deployment Notes

## 1. Firebase Admin secret

Do not upload or commit `serviceAccountKey.json` to Vercel or GitHub.

Convert it to one-line JSON on Windows PowerShell:

```powershell
$json = Get-Content .\serviceAccountKey.json -Raw | ConvertFrom-Json | ConvertTo-Json -Compress
$json
```

Add the printed value to Vercel as:

```env
FIREBASE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"...","private_key":"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n","client_email":"..."}
```

The app also accepts `FIREBASE_SERVICE_ACCOUNT` for compatibility, but prefer `FIREBASE_SERVICE_ACCOUNT_JSON`.

## 2. Required Vercel environment variables

Set these in Vercel Project Settings -> Environment Variables:

```env
NODE_ENV=production
PUBLIC_BASE_URL=https://your-project.vercel.app
CORS_ORIGIN=https://your-project.vercel.app
FIREBASE_SERVICE_ACCOUNT_JSON={...one-line-service-account-json...}
ADMIN_EMAIL=admin@example.com
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=
```

If you use multiple admin emails, separate them with commas:

```env
ADMIN_EMAIL=owner@example.com,manager@example.com
```

If you use both the Vercel domain and a custom domain, allow both origins:

```env
CORS_ORIGIN=https://your-project.vercel.app,https://yourdomain.com
```

## 3. Vercel behavior

`api/index.js` exports the Express app for Vercel serverless runtime.

Locally, `npm run dev` still starts the server on `PORT` or `3000`.

## 4. After deployment

Update these dashboards with the live URL:

- Firebase Authentication -> Settings -> Authorized domains
- Razorpay Dashboard -> Website/App URL
- Razorpay Dashboard -> Webhook URL, if payment webhooks are implemented

Webhook URL format:

```text
https://yourdomain.com/api/payment/webhook
```

This project copy does not currently include a Razorpay payment route, so add that route before enabling automatic live coin credits through Razorpay.
