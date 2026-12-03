# mint-notes

Desklet de notas para Cinnamon (Linux Mint): texto y/o checklists, grupos, tareas por hacer / hechas / borradas y papelera de reciclaje. Estética de tarjeta de vidrio.

## Instalación

```bash
git clone https://github.com/juantopoarg/mint-notes.git
cd mint-notes
./install.sh
```

Luego: clic derecho en el escritorio → Agregar desklets → **Notas**.
Si no aparece: `Alt+F2`, escribir `r`, Enter.

## Uso

- Botón de flecha en la cabecera: expande el desklet centrado en pantalla. Se cierra con el mismo botón, `Esc` o clic fuera de la tarjeta.
- Grupos: botones `+` y lápiz junto a las pestañas de grupo.
- Tareas: casilla para marcar como hecha (tachada), `×` para borrar (va a la papelera).
- Papelera: restaurar, eliminar definitivamente o vaciar. Vaciado automático configurable.
- Botón de información (ⓘ) en la vista expandida: sección "Acerca de" con el link al repositorio y la donación.

## Actualizaciones automáticas

El desklet consulta `notas@fg/metadata.json` de la rama `main` de este repositorio según la frecuencia configurada (por defecto cada 12 h). Si hay una versión mayor, descarga los archivos, los valida, guarda un backup de la versión anterior y los reemplaza. Se configura en los ajustes del desklet, con un botón para buscar ahora.

Para publicar una actualización: subir los cambios a `notas@fg/` y **aumentar `version` en `notas@fg/metadata.json`**.

Si tras actualizar no se ven los cambios: `Alt+F2`, `r`, Enter.

## Datos

Las notas se guardan en `~/.local/share/notas-desklet/notas.json`, fuera de la carpeta del desklet: actualizar o reinstalar no las toca. Backups de versiones anteriores del código: `~/.local/share/notas-desklet/backup/`.

## Donation

**Donation:** If this project help you, you can give me a tip :)

[![Donate](https://i.imgur.com/6pMw6P6.png)](https://www.paypal.com/donate/?hosted_button_id=Q9VZZG5U83NC8)
