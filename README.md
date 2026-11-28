# ShowAI

Organizador de misiones para coordinar las IAs que ya usas. Cada turno tiene un rol, un asistente y una tarea. La entrega de un turno se guarda en el tablero y pasa como contexto a los asistentes de los turnos siguientes.

## Arranque local

Necesitas Node.js 24 o superior. El proyecto usa SQLite incluido en Node.js y no tiene dependencias de npm.

```sh
npm start
npm test
```

Abre [ShowAI en localhost](http://127.0.0.1:3000). Crea un espacio y guarda su clave de recuperación si quieres abrirlo desde otro navegador.

## Despliegue en Vercel

El repositorio incluye `vercel.json` y una función Node en `api/index.js`. Crea un proyecto de Vercel conectado al repositorio y conecta un almacén privado de Vercel Blob. El proyecto detecta `BLOB_STORE_ID` o `BLOB_READ_WRITE_TOKEN` y usa Blob para conservar espacios, misiones, códigos y entregas entre invocaciones.

Puedes definir `SHOWAI_ACCESS_KEY` como variable cifrada para exigir una clave antes de crear un espacio. Sin esa variable, la creación de espacios queda abierta. Las claves de recuperación siguen siendo necesarias para leer cada espacio.

## Conectar tu app de IA

Para usarlo con una app de IA remota, ejecuta ShowAI como un proceso Node en un servidor con HTTPS. Conserva la base de datos en un volumen persistente. Por ejemplo, detrás de un proxy HTTPS que reenvía al puerto 3000:

- `SHOWAI_ORIGIN` con la URL pública exacta, por ejemplo `https://showai.example.com`.
- `SHOWAI_ACCESS_KEY` con una clave de acceso a la instancia de al menos 24 caracteres, exclusiva para crear espacios. Entrégala solo a quienes invites.
- `SHOWAI_DB` con la ruta de la base SQLite cuando ejecutas ShowAI fuera de Vercel. El valor local por defecto es `./data/showai.sqlite`.
- `HOST` y `PORT` si necesitas cambiar la escucha de Node. Por defecto usa `127.0.0.1:3000`.

Agrega la URL `https://tu-dominio/mcp` como conector personalizado de tipo Streamable HTTP. El cliente debe admitir las herramientas MCP de lectura y escritura con inicialización de la familia 2025. El transporte es sin sesiones y responde con JSON. El endpoint anuncia sus herramientas sin OAuth, mientras que cada llamada requiere un código de ShowAI para acceder a una misión.

- [Agregar un conector personalizado a Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
- [Agregar un servidor MCP a ChatGPT](https://developers.openai.com/api/docs/guides/custom-mcp-server). La disponibilidad de las acciones depende del plan, del cliente y de los permisos del espacio de trabajo.

## Dos entradas al mismo tablero

1. **Desde el organizador.** Crea una misión, asigna los turnos y selecciona **Preparar turno**. Pega el mensaje en la app de IA con ShowAI activo. El asistente consulta la tarea y publica la entrega mediante el conector. Cuando termina, puedes abrir el siguiente turno en el asistente que corresponda.
2. **Desde tu app de IA.** En el organizador selecciona **Conectar IA → Preparar misión desde un chat**. Pega el mensaje en tu app de IA y pídele definir el objetivo, los roles y el orden. Una vez que apruebes la propuesta, la IA crea la misión en tu espacio.

ShowAI coordina el estado y el intercambio de entregas. La inferencia ocurre en la app de IA que abres, con tu cuenta. El paso entre aplicaciones requiere abrir el chat y pegar el mensaje de cada turno. ShowAI no necesita claves de OpenAI o Anthropic ni automatiza el inicio de sesión.

Los códigos de misión vencen en 24 horas. Generar otro para el mismo turno revoca el anterior. Un código de creación permite guardar una sola misión y devuelve la misma referencia si se repite la llamada. La etiqueta del asistente sirve para organizar el trabajo y no verifica la identidad de la cuenta que usa el código.

## Pruebas

`npm test` verifica la inicialización MCP, el flujo de dos turnos, la creación desde el chat, los reintentos, el aislamiento entre espacios y la persistencia tras reiniciar.
