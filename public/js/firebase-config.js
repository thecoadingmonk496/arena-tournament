var firebaseConfig = {
  apiKey: 'AIzaSyCy_gNw6vtW6CQtJ-z70Pjl24hHrvP1ZzM',
  authDomain: 'free-fire-tournament-e8ea4.firebaseapp.com',
  projectId: 'free-fire-tournament-e8ea4',
  storageBucket: 'free-fire-tournament-e8ea4.firebasestorage.app',
  messagingSenderId: '221662629161',
  appId: '1:221662629161:web:d16b16a129d680df023b38',
};

if (!firebase.apps || !firebase.apps.length) {
  firebase.initializeApp(firebaseConfig);
}

window.auth = firebase.auth();
window.db = firebase.firestore ? firebase.firestore() : null;
