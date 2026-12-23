# Privacy policy – Intelligent label printing

_Last updated: 23 December 2026_

Intelligent label printing (the Chrome extension and its helper app) is free, open-source software. It is built to work entirely on your computer.

## What the extension accesses
- **The PDF files you choose to print.** These come from the current tab, a link you right-click, a file you open, or your recent downloads. Shipping labels contain names and addresses. The extension reads these files only to crop and print them.
- **PDFs downloaded from sites you list**, if you turn on automatic printing. It is off by default.
- **Shipping codes or text you ask it to print.** They are used only to make the label.
- **Your settings.** Printer profiles and options are stored locally in your browser (`chrome.storage`). If you use **Export to file**, they are saved to a file you choose.
- **Your printers.** The helper app lists the printers and paper sizes installed on your computer and sends print jobs to the printer you select.

## What we do not do
- We do not send your labels, files, settings or any other data to any server.
- We do not collect analytics, usage statistics or crash reports.
- We do not sell or share any data with anyone.
- The extension contains no advertising and no remote code.

## Network access
The extension downloads a PDF only when you ask it to print that PDF, using your existing login in the browser. The only other links are the ones you click yourself: the GitHub page to download the helper, and the optional Ko-fi donation page.

## What stays on your computer
- When you print a link that leads to another website, Chrome first saves the PDF in your Downloads folder. The extension deletes that file once it has been read. Files you download yourself are not touched.
- The last previewed label is kept in the browser's memory until you close the browser.
- The print job is named after the file or the shipping code, so this name can appear in the system's print queue and in notifications.

## The helper app
The helper app runs only when the extension asks it to print, list printers, or read a PDF you selected. It reads only PDF files. It does not connect to the internet. If a PDF you opened or downloaded is on a network drive, your system reads it from there.

## Contact
Questions or concerns: open an issue at https://github.com/kepak1/intelligent-label-printing/issues.
