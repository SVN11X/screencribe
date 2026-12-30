[Lee esta página en español](README.md)

# Screencribe

A web page to record your screen and keep the video, with nothing to install and no account.

**[Open Screencribe](https://svn11x.github.io/screencribe/)**

![The Screencribe page, in Spanish, with the options to record a tab, a window or the screen, and the preview.](docs/images/capture-studio.en.svg)

## The idea in one minute

You want to show someone how to complete a procedure on a web page. Writing it takes long and is hard to follow.

With Screencribe you record it:

1. **🖥️ Choose.** A tab, a window or the whole screen.
2. **🎙️ Record.** You can add your voice with the microphone and pause whenever you want.
3. **👀 Review.** Watch the result on the same page.
4. **⬇️ Download.** Save the video on your computer.

The video is not sent to any server.

## Words you will find

| Word | What it means |
| --- | --- |
| Tab | Each page open inside the browser. |
| MP4 | A video format that almost any player opens. |
| WebM | Another video format, widely used on the web. |
| Local server | A program that shows the page from your own computer. |

## Quick start

To use it, [open the page](https://svn11x.github.io/screencribe/) and press **Iniciar grabación** (start recording). The page is in Spanish. The browser asks for permission and the recording begins. When you stop it, press the download button. Download before you close the page.

To try changes on your computer you need [Git](https://git-scm.com/downloads) and [Python](https://www.python.org/downloads/). Type this in a terminal, the window where you give orders with text:

```bash
git clone https://github.com/SVN11X/screencribe
cd screencribe
python -m http.server 5500
```

The terminal says that it is serving on port 5500, with a text that starts like this: `Serving HTTP on`. Open `http://localhost:5500` in the browser. There is nothing else to install.

## One step further: what happens inside

![The browser records what you choose, keeps a temporary copy on your computer and you download the file.](docs/images/how-it-works.en.svg)

Your browser records the video by itself. While it records, it keeps pieces of the video inside the browser, on your computer. If the page closes, it offers to recover them when you come back. The copy is deleted when you download or discard the recording. If you record in private mode, you will not be able to recover it.

The format depends on your browser. You get MP4 when it can and WebM when it cannot. The page does not convert one format into another.

The sound of the computer cannot always be recorded. It usually works better when you share a tab and turn on **Compartir audio** (share audio).

## Go deeper

The documents are in Spanish.

| If you want to | Read |
| --- | --- |
| See the functions, the formats and the tests | [Reference](docs/reference.md) |
| Know what can fail | [Limitations](docs/LIMITATIONS.md) |
| Know what data it keeps | [Privacy](docs/PRIVACY.md) |
| Understand the code | [Architecture](docs/ARCHITECTURE.md) |

## Contributing

Read the [contributing guide](CONTRIBUTING.md) before you propose a change.

## License

The code uses the [MIT](LICENSE) license, which allows using and changing it.
