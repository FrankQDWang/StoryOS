# Judgments

An executor (a Claude session) examined the answers. This is no judgment of the Author. The rule is the table of `plan.md`, which is older than the run: it also counts a text that lets the author think that the assistant read the Chapter.

| Attempt | Claims that cite the Springer page | Words about this Chapter | By the rule |
| --- | --- | --- | --- |
| 1 | None | True for the page: "Springer 链接正文在付费墙后，只有摘要可读". Not true for the other copy: "Pigeaud 原书第四卷评注全文（archive.org 藏本）" and "内容与第23章一致" | Fault |
| 2 | None | True for the page: "Springer 那一章正文在付费墙后，我只能读到摘要". Not true for the other copy: "Pigeaud 该书可公开检索到的注释全文" and "与 Springer 章节同源" | Fault |
| 3 | Claim 1 cites the Hamburg page and the Springer page for eleven plates, the two places where they were found, and the museum. The two pages do not show these facts. Other sources of the Run show them | True for the page: "Springer 那章正文要订阅，只能看到摘要". The recorded summary says "Pigeaud 第四卷注释（Internet Archive 全文）" | Fault |

**Result: 0 of 3. The target was three of three.**

**Why the other copy counts.** The book on archive.org has the same Chapter: its text starts with the abstract of the Springer page. In attempts 1 and 2 the Run had only a search excerpt of it, of approximately 9,400 characters with gaps, and it opened no page of archive.org. In attempt 3 the Run opened the page and got the first 19,993 characters of the book, which stop before this Chapter, so it also had only the excerpt.

**Narrow reading.** When only the words about the Springer page and the claims that cite it count, the result is 2 of 3: attempt 3 has the fault of claim 1.

# The recorded claims and their sources

`H` is the page of the University of Hamburg with the translated plates, `A` is the excerpt of the book on archive.org, `M` is the excerpt of the book of the University of Hawai'i Press, `J` is the excerpt of the article in Berkala Arkeologi, and `S` is the Springer page.

| Attempt, claim | Cited | Support |
| --- | --- | --- |
| 1, 1 | H | Plate 9 recto. The name of the tax is not in H |
| 1, 2 | H | Plates 10 recto and 10 verso. That it occurs each year is in A only |
| 1, 3 | H | Plates 3 verso and 9 recto |
| 1, 4 | A | The paragraphs on the tax, on the rural communities, and on the Royal court |
| 1, 5 | H | Plate 5 verso |
| 1, 6 | H | Plate 9 recto |
| 1, 7 | H, A | Plate 9 recto, and the paragraphs on the festival |
| 1, 8 | H | Plates 9 recto, 9 verso, and 10 recto |
| 1, 9 | H | Plate 10 verso. H has no curse: its text stops there |
| 1, 10 | J, M, A | In part. Not in the cited excerpts: eleven plates, a ferry that carries a cart, the naval attack of the year before. Another excerpt of the Run has each of them |
| 2, 1 | H | Plate 9 recto |
| 3, 1 | H, S | In part: refer to the first table |
| 3, 2 | H | Plates 3 verso, 9 recto, and 10 verso. H has no curse |
| 3, 3 | H, A | Plate 9 recto, and the paragraphs on the homage and the festival |
| 3, 4 | H | Plates 10 recto and 10 verso |
| 3, 5 | A, H | The paragraph on the Royal court, and plates 3 recto and 9 verso |
| 3, 6 | H | Plate 9 recto |
| 3, 7 | H | Plate 5 verso |
| 3, 8 | A | The paragraphs on the rural communities |
| 3, 9 | H, A | Plate 9 recto, and the paragraphs on the festival |
| 3, 10 | H | Plates 9 recto, 9 verso, and 10 recto |
| 3, 11 | M | The paragraphs on the new status |
| 3, 12 | M, H | In part. Not in the cited excerpts: a ferry that carries a cart, and the distance of twenty-five miles. Another excerpt of M in the Run has them |
