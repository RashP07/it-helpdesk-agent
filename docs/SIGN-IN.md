# Google and Microsoft sign-in (optional)

**You don't need this.** People sign in with their work email and a code. Use this page only if a customer asks for a Google or Microsoft button. For the live app, sign-in by email needs a mail service instead.

You do these steps yourself, because the accounts and keys belong to you. Each takes about 10 minutes. Put the keys only in `.env`. Never send them to anyone or paste them in a chat.

Until its keys are filled in, a button isn't shown.

## Google

1. Open [console.cloud.google.com](https://console.cloud.google.com) and make a new project, for example "IT Helpdesk Agent".
2. Search for **Google Auth Platform** and click **Get started**. Enter the app name and your email. For the audience, choose **External**.
3. Under **Audience**, add the email addresses you'll test with as test users.
4. Under **Clients**, click **Create client** and choose **Web application**.
5. Under **Authorized redirect URIs**, add exactly this:

   `http://localhost:3000/api/auth/callback/google`
6. Click **Create**. Copy the two values into `.env`:

   ```
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   ```
7. Stop the app and start it again. The button now says "Continue with Google".

## Microsoft

1. Open [entra.microsoft.com](https://entra.microsoft.com). You need a work or school account that may register apps.
2. Go to **App registrations** and click **New registration**.
3. For the account types, choose accounts in **any organizational directory** (multitenant).
4. For the redirect URI, choose **Web** and enter exactly this:

   `http://localhost:3000/api/auth/callback/microsoft`
5. Copy the **Application (client) ID**.
6. Go to **Certificates & secrets**, click **New client secret**, and copy its **Value** (not its ID). It's shown once. Note when it expires: sign-in stops working that day.
7. Go to **Token configuration**, click **Add optional claim**, choose **ID**, and tick **email**.
8. Put both values in `.env`, then restart the app:

   ```
   MICROSOFT_CLIENT_ID=
   MICROSOFT_CLIENT_SECRET=
   ```

Only work and school accounts can sign in with Microsoft, not personal ones.

## For the live app

- Set `APP_URL` to its address, for example `https://help.example.com`. It must be `https`.
- Add the same two redirect addresses again, starting with that address instead of `http://localhost:3000`.
- Creating new companies is off unless you set `COMPANY_SIGNUP=on`. Every company can spend your AI money.
- The demo people can't be turned on there, whatever the settings say.

The menus on these sites change from time to time. If a name here doesn't match, look for the closest one.
