# UI unification mockup (approved by Del 2026-12-10)

Artifact: https://claude.ai/artifact/Y2C1QbGGYKWS2q8wkViLNx

Rule from Del: keep today's live look, layout, menu and every feature. Only the numbered (orange) changes are approved.

Sales list (Main.dc.html)
1. KPI cards and charts go into one collapsible "Göstəricilər" block (open by default, state remembered); the list starts in the first screen.
2. Title "Satış Fakturaları" -> "Satış fakturaları" (sentence case everywhere).

New sales invoice (Form.dc.html)
1. Title once (no second card); document number and "Qaralama" chip next to it; "Sənəd tarixi" moves into the payment fields row.
2. Buttons stay at the top, one style: only "Təsdiqlə və keçir" is primary (teal); the black "Layihə kimi saxla" becomes secondary (white).
3. "Zəhmət olmasa müştərini seçin!" moves under the customer field.
4. Payment terms and date fields use the same controls as other fields (no native select / date input); dates dd.mm.yyyy.
5. Placeholders "-- Müştərini seçin --" -> "Müştərini seçin" everywhere.
6. "+ + Məhsul / Komplekt Seçimi (Modal)" -> "Məhsul / komplekt seç"; black "Yeni məhsul" becomes secondary.

Invoice page (Record.dc.html)
1. Breadcrumb fixed: "Ticarət › Satış › SS-…" (today wrongly "Satış › Yeni satış fakturası › SS-…").
2. Ten buttons in two rows -> visible: Dəyiş (administrator), Çap et, Ödəniş qəbul et (primary) + "⋯" menu with Excel yüklə, PDF yüklə, Təhvil-təslim aktı, Anbara göndər, e-Qaimə (XML), e-Qaimə (JSON), separator, Ləğv et (red, last). Nothing removed.
3. "e-Qaimə Eksport · XML_ETAXES" -> "e-Qaimə (XML)", "… JSON_STANDARD" -> "e-Qaimə (JSON)".
4. UPPERCASE labels (MÜŞTƏRİ, TARİX…) written in normal case.

Checklist.dc.html lists every feature of the three screens; all must remain.
