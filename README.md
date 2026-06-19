# 🔥 Free Fire Tournament Platform

A full-stack tournament platform with an in-game **FF Coins** currency system. Users buy coins with INR (manual admin approval), join tournaments using coins, and win coin prizes.

## ✨ Features

- **FF Coins Wallet**: Virtual currency system with full audit trail
- **Tournament System**: Browse, join (with coin deduction), view room details
- **Manual Coin Purchases**: Upload payment proof → admin approves → coins added
- **Result Submissions**: Upload match screenshots with UPI ID for cashout
- **Admin Dashboard**: Create tournaments, approve purchases, verify winners, manage wallets
- **Atomic Transactions**: All wallet operations use Firestore transactions (no negative balances)
- **100 Free Coins**: Welcome bonus on registration

## 🛠️ Tech Stack

- **Backend**: Node.js + Express
- **Database**: Firebase Firestore
- **Auth**: Firebase Authentication
- **Storage**: Firebase Storage (screenshots)
- **Frontend**: Vanilla HTML/CSS/JS (mobile-first dark theme)
- **Deployment**: Vercel-ready

## 📦 Setup

### 1. Clone & Install

```bash
cd "Free Fire Tournament"
npm install
```

### 2. Firebase Setup

1. Go to [Firebase Console](https://console.firebase.google.com/)
2. Create a project (or use existing)
3. Enable **Authentication** → Email/Password sign-in
4. Enable **Firestore Database** (start in test mode for dev)
5. Enable **Storage**
6. **Web App**: Project Settings → General → Add Web App → copy config
7. **Service Account**: Project Settings → Service Accounts → Generate New Private Key
8. Save the JSON file as `serviceAccountKey.json` in the project root

### 3. Configure

**`.env`** — Update with your Firebase project values:
```
FIREBASE_SERVICE_ACCOUNT_PATH=./serviceAccountKey.json
FIREBASE_STORAGE_BUCKET=your-project.appspot.com
ADMIN_EMAIL=your-admin-email@example.com
PORT=3000
```

**`public/js/firebase-config.js`** — Replace placeholders with your Firebase web config.

### 4. Set Admin User

1. Register a user with the email matching `ADMIN_EMAIL` in `.env`
2. That user can access `/admin.html`

### 5. Run Locally

```bash
npm run dev
```

Open `http://localhost:3000` in your browser.

### 6. Firestore Indexes

Create these composite indexes in Firebase Console → Firestore → Indexes:

| Collection | Fields | Order |
|---|---|---|
| `walletTransactions` | `userId` ASC, `timestamp` DESC | |
| `coinPurchaseRequests` | `userId` ASC, `requestedAt` DESC | |
| `submissions` | `userId` ASC, `submittedAt` DESC | |
| `tournamentRegistrations` | `tournamentId` ASC, `userId` ASC | |

> **Tip**: Firestore will show index creation links in the server console errors — just click them!

## 🚀 Deploy to Vercel

1. Push to GitHub
2. Import in [Vercel](https://vercel.com)
3. Add environment variables:
   - `FIREBASE_SERVICE_ACCOUNT` = paste the entire JSON content of your service account key
   - `FIREBASE_STORAGE_BUCKET` = your-project.appspot.com
   - `ADMIN_EMAIL` = your admin email
4. Deploy!

## 📁 Project Structure

```
Free Fire Tournament/
├── api/index.js              # Express server + Firebase init
├── middleware/auth.js         # Firebase token verification
├── routes/
│   ├── tournaments.js         # Browse & join tournaments
│   ├── results.js             # Submit match results
│   ├── wallet.js              # Balance, top-up, register
│   └── admin.js               # Admin CRUD & approvals
├── public/
│   ├── index.html             # Tournaments list
│   ├── login.html             # Login page
│   ├── register.html          # Registration page
│   ├── tournament.html        # Tournament details + join
│   ├── room.html              # Room ID/password display
│   ├── submit-result.html     # Result submission
│   ├── buy-coins.html         # Coin purchase form
│   ├── profile.html           # Wallet, transactions, history
│   ├── admin.html             # Admin dashboard
│   ├── css/style.css          # Mobile-first dark theme
│   └── js/
│       ├── firebase-config.js # Firebase web config
│       ├── auth.js            # Auth state management
│       ├── api.js             # API helpers with token
│       └── wallet.js          # Wallet display utility
├── .env                       # Environment variables
├── vercel.json                # Vercel deployment config
├── package.json
└── README.md
```

## 🔒 Security Notes

- All API routes require Firebase authentication
- Admin routes check `ADMIN_EMAIL` match
- Wallet operations use Firestore transactions (atomic)
- No negative balance allowed
- Duplicate tournament joins prevented
- Winners can only be marked once per submission
