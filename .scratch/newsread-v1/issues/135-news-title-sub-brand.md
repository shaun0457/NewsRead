# 135 Drop the publisher's sub-brand from news titles

**Status:** done（PR #137，2026-12-02）
**GitHub:** #135

## Problem

Liberty Times finance articles end their title with a sub-brand: 「… - 自由財經」. The page's publisher (og:site_name) is 「自由時報電子報」, so `clean_title` does not see the last segment as the site's name, and the tail shows in the library list, the reader header and the today page.

## Done when

- A last title segment made only of Chinese characters, 3 to 7 long, that starts with the same two characters as a Chinese publisher name of 3 or more characters, and whose rest is a section name (財經, 體育, …), optionally followed by 網, 雲 or 頻道, is treated as the site's name and dropped
- A segment that only shares the first two characters but does not continue with a section name (「中央銀行」 for 「中央社」), one that differs in the second character, and one longer than 7 characters, stay

## Out of scope

- Sub-brands written in Latin letters (「ETtoday財經雲」)
- Sub-brands that do not start with the publisher's first two characters
- Items already in the library (re-import the URL to clean one)
