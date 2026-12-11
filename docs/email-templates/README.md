# Supabase Auth emails

The two emails Supabase sends for us, in az, en and ru. The language is the user's `user_metadata.locale`
(kept by the app); Azerbaijani when it is missing.

| Supabase template | Body | Subject |
| --- | --- | --- |
| Reset password | `reset-password.html` | `reset-password.subject.txt` |
| Invite user | `invite-user.html` | `invite-user.subject.txt` |

Supabase does not read these files. To change an email: edit the file here, run
`node scripts/email-previews.mjs` and look at `preview/`, then paste the file into
Supabase > Authentication > Emails > Templates and save.

The logo is `public/email/logo.png`, served as https://erp.del-groups.com/email/logo.png. Keep that address:
emails already sent load it from there.

Single-tenant only: the logo, the site and the company name are Del Groups'.
