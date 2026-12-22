<?php

// Textos de mailway_adjuntos. $nombre, $limite, $pct y $motivo los pone
// mailway_adjuntos.js.
$labels = [];
$labels['adjuntar'] = 'Adjuntar';
$labels['adjuntar_archivos'] = 'Adjuntar archivos';
$labels['adjuntos'] = 'Adjuntos';
$labels['insertar_imagen'] = 'Insertar imagen';
$labels['desde_ordenador'] = 'Desde su ordenador';
$labels['desde_web'] = 'Desde una dirección web';
// Zona que aparece al arrastrar archivos sobre la redacción.
$labels['soltar'] = 'Suelte los archivos aquí';
$labels['soltar_detalle'] = 'Se adjuntan al mensaje. Hasta $limite por archivo.';
$labels['soltar_texto'] = 'Insertar en el texto';
$labels['soltar_texto_detalle'] = 'Imágenes PNG, JPEG, GIF o WebP. El resto se adjunta.';
// Fichas de los adjuntos.
$labels['subiendo'] = 'Subiendo…';
$labels['subiendo_pct'] = 'Subiendo… $pct %';
$labels['subiendo_nombre'] = 'Subiendo $nombre';
$labels['en_texto'] = 'En el texto';
$labels['quitar'] = 'Eliminar';
$labels['quitar_nombre'] = 'Eliminar $nombre';
$labels['cancelar'] = 'Cancelar';
$labels['cancelar_nombre'] = 'Cancelar la subida de $nombre';
$labels['reintentar'] = 'Reintentar';
$labels['reintentar_nombre'] = 'Volver a subir $nombre';
// Nombre de una imagen pegada o arrastrada sin nombre: imagen-1.png.
$labels['imagen'] = 'imagen';
// Motivos por los que no se adjunta un archivo.
$labels['error_tamano'] = 'El archivo supera el límite de $limite.';
$labels['error_total'] = 'Los adjuntos de un mensaje no pueden superar $limite en total.';
$labels['error_vacio'] = 'El archivo está vacío.';
$labels['error_carpeta'] = 'No se puede adjuntar una carpeta. Comprímala o elija sus archivos.';
$labels['error_red'] = 'No se ha podido subir el archivo. Compruebe la conexión.';
$labels['error_servidor'] = 'No se ha podido adjuntar el archivo.';
// Error de un archivo concreto, en los avisos del editor y para lectores de
// pantalla: «captura.png: El archivo supera el límite de 25 MB.»
$labels['error_nombre'] = '$nombre: $motivo';
$labels['cancelada'] = 'Se ha cancelado la subida de $nombre.';
$labels['resto_adjuntado'] = 'Los archivos que no son imágenes PNG, JPEG, GIF o WebP se han adjuntado al mensaje.';
// Avisos para lectores de pantalla.
$labels['aviso_adjuntado'] = 'Se ha adjuntado $nombre.';
$labels['aviso_insertada'] = 'Se ha insertado $nombre en el texto.';
$labels['aviso_quitado'] = 'Se ha eliminado $nombre.';
