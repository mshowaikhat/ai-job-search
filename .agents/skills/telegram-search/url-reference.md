# Telegram preview pages

## Endpoints

| Request | What it returns |
|---------|-----------------|
| `GET https://t.me/s/<channel>` | The channel's newest 20 posts, oldest first, as HTML. No login. |
| `GET https://t.me/s/<channel>?before=<id>` | The 20 posts before post `<id>`. The page holds a link `href="/s/<channel>?before=<oldest id on it>"` while older posts exist. |
| `GET https://lnkd.in/<code>` | `301` with `Location:` the link's target (followed with `redirect: "manual"`, at most 3 hops). |

A group, a private channel or a user has no preview page: `t.me/s/<name>` answers with a redirect to `t.me/<name>`
(the join page). `t.me` has no `robots.txt` (it answers 404).

## One post

Each post is a `<div class="tgme_widget_message_wrap ...">` holding `<div class="tgme_widget_message ..." data-post="<channel>/<id>">`.

| Field | Markup |
|-------|--------|
| id | `data-post="<channel>/<id>"` |
| date | `<a class="tgme_widget_message_date" ...><time datetime="2026-12-03T12:12:30+00:00">` (UTC) |
| edited | `<span class="tgme_widget_message_meta">edited &nbsp;<a ...>` |
| caption | `<div class="tgme_widget_message_text js-message_text">`, lines split by `<br/>`, links as `<a href="...">label</a>` |
| photos | one `<a class="tgme_widget_message_photo_wrap ...">` per picture |
| reply | `<a class="tgme_widget_message_reply ..." href="https://t.me/<channel>/<id>">`; it holds the answered post's text in a `js-message_reply_text` div, which is not the caption |
| forward | `<div class="tgme_widget_message_forwarded_from">Forwarded from <a class="tgme_widget_message_forwarded_from_name" href="https://t.me/<channel>/<id>">` |
| service row | `service_message` in the post's class list ("pinned a photo") |

The channel's display name is the page's `<meta property="og:title">`.

## Caption shape seen on graduate-jobs channels

```
<kind> | <company>
<role>
- Registration: <a>Apply Now</a>
<role>
- Registration: <a>Apply Now</a>
- About Program: <a>Learn More</a>
```

A post may hold several `<kind> | <company>` blocks. "Registration: SOON" means no way to apply yet. Some offers say
to apply by email or a phone number on the Registration line, with no link.
