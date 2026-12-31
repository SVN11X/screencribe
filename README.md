[Read this page in English](README.en.md)

# Screencribe

Una página web para grabar tu pantalla y guardar el video, sin instalar nada ni crear una cuenta.

**[Abrir Screencribe](https://svn11x.github.io/screencribe/)**

![La página de Screencribe con las opciones para grabar una pestaña, una ventana o la pantalla, y la vista previa.](docs/images/capture-studio.es.svg)

## La idea en un minuto

Quieres mostrarle a alguien cómo se hace un trámite en una página. Escribirlo toma mucho y se entiende poco.

Con Screencribe lo grabas:

1. **🖥️ Elige.** Una pestaña, una ventana o toda la pantalla.
2. **🎙️ Graba.** Puedes sumar tu voz con el micrófono y pausar cuando quieras.
3. **👀 Revisa.** Mira el resultado en la misma página.
4. **⬇️ Descarga.** Guarda el video en tu equipo.

El video no se envía a ningún servidor.

## Palabras que vas a encontrar

| Palabra | Qué significa |
| --- | --- |
| Pestaña | Cada página abierta dentro del navegador. |
| MP4 | Un formato de video que abre casi cualquier reproductor. |
| WebM | Otro formato de video, muy usado en la web. |
| Servidor local | Un programa que muestra la página desde tu propio equipo. |

## Inicio rápido

Para usarlo, [abre la página](https://svn11x.github.io/screencribe/) y pulsa **Iniciar grabación**. El navegador te pide permiso y la grabación empieza. Al detenerla, pulsa el botón de descarga. Descarga antes de cerrar la página.

Para probar cambios en tu equipo necesitas [Git](https://git-scm.com/downloads) y [Python](https://www.python.org/downloads/). Escribe esto en una terminal, la ventana donde se dan órdenes con texto:

```bash
git clone https://github.com/SVN11X/screencribe
cd screencribe
python -m http.server 5500
```

La terminal avisa que está sirviendo en el puerto 5500, con un texto que empieza así: `Serving HTTP on`. Abre `http://localhost:5500` en el navegador. No hay nada más que instalar.

## Un paso más: qué pasa por dentro

![El navegador graba lo que eliges, guarda una copia temporal en tu equipo y tú descargas el archivo.](docs/images/how-it-works.es.svg)

Tu navegador graba el video por sí mismo. Mientras graba, guarda pedazos del video dentro del navegador, en tu equipo. Si la página se cierra, al volver te ofrece recuperarlos. La copia se borra cuando descargas o descartas la grabación. Si grabas en modo privado, no la podrás recuperar.

El formato depende de tu navegador. Sale MP4 cuando puede y WebM cuando no. La página no convierte de un formato a otro.

El sonido de la computadora no siempre se puede grabar. Suele funcionar mejor al compartir una pestaña y activar **Compartir audio**.

## Para profundizar

| Si quieres | Lee |
| --- | --- |
| Ver las funciones, los formatos y las pruebas | [Referencia](docs/reference.md) |
| Saber qué puede fallar | [Limitaciones](docs/LIMITATIONS.md) |
| Saber qué datos guarda | [Privacidad](docs/PRIVACY.md) |
| Entender el código | [Arquitectura](docs/ARCHITECTURE.md) |

## Contribuir

Lee la [guía para contribuir](CONTRIBUTING.md) antes de proponer un cambio.

## Licencia

El código usa la licencia [MIT](LICENSE), que permite usarlo y modificarlo.
