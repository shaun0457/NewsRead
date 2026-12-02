# 133 Drop site boilerplate from imported news text

**Status:** in-review
**GitHub:** #133

## Problem

Imported news pages keep site furniture as article paragraphs, and it is translated and shown in the reader: other stories' headlines (all links), navigation labels (延伸閱讀, 看更多, 上一篇, 下一篇, Share this article), sponsor notices, "Contact … for any questions or corrections", comment-section rules, and separator lines such as `___`.

## Done when

- A paragraph that is 80 % or more link text is dropped
- A paragraph with no letters or digits is dropped
- Known navigation labels and boilerplate sentences are dropped
- An end marker (延伸閱讀, 相關新聞, 文章標籤, Related articles, Disclaimer, Sources…) cuts the rest, only when at least half of the article's text comes before it; earlier, only the label is dropped
- Real paragraphs with a few links, and short real headings (Summary, Risks), stay

## Out of scope

- Bylines, photo credits and author bios
- Items already in the library (re-import the URL to clean one)
- Site-specific promotional lines that are not links
