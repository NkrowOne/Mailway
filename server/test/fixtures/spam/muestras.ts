/**
 * Correos de ejemplo para el filtro de correo no deseado. Todos inventados:
 * remitentes, negocios y textos. `spam` son los que hoy llegan a un buzón
 * publicado en una web; `bueno`, los que se parecen y no pueden apartarse.
 */
export interface Muestra {
  id: string;
  /** «Nombre <dirección>» */
  de: string;
  asunto: string;
  texto: string;
  /** Cabeceras de más («Reply-To»…). */
  cabeceras?: Record<string, string>;
}

export const SPAM: Muestra[] = [
  { id: 'seo-es', de: 'Marta Ruiz <marta.ruiz.seo@gmail.com>', asunto: 'Posicionamiento web', texto: 'Hola,\n\nHe estado revisando su página web y he visto que no aparece en los primeros resultados de Google. Podemos posicionar su web en la primera página de Google en 3 meses.\n\n¿Le interesa que le envíe un informe SEO gratuito?\n\nUn saludo,\nMarta' },
  { id: 'seo-es-empresa', de: 'Agencia Impulso <info@agencia-impulso.example>', asunto: 'Mejore la visibilidad de su negocio', texto: 'Estimado propietario:\n\nSomos una agencia especializada en posicionamiento SEO. Hemos analizado su sitio web y hemos detectado varios errores que impiden que aparezca en las primeras posiciones de Google.\n\nLe ofrecemos una auditoría SEO gratuita y sin compromiso.' },
  { id: 'seo-en', de: 'Emily Carter <emily.carter.web@gmail.com>', asunto: 'Website issues', texto: 'Hi,\n\nI was going through your website and found that it is not ranking on the first page of Google. We can place your website on Google\'s 1st page. May I send you a quote and SEO packages?\n\nRegards,\nEmily' },
  { id: 'seo-en-2', de: 'Rahul Mehta <rahul@bestseoindia.example>', asunto: 'Re: SEO proposal', texto: 'Hello,\n\nHope you are doing well. We are a leading digital marketing company based in India. We provide SEO services, link building and guaranteed top 10 rankings at affordable price.\n\nLet me know if you are interested and I will send you our price list.' },
  { id: 'web-en', de: 'Anjali Sharma <anjali.webdev@outlook.com>', asunto: 'Website redesign', texto: 'Hi there,\n\nI came across your website and noticed it could use a redesign. We are a web design and development company with 200+ developers. Can I send you our portfolio and price list?\n\nThanks' },
  { id: 'enlaces-en', de: 'Outreach Team <sara@linkoutreach.example>', asunto: 'Guest post on your site', texto: 'Hi,\n\nI would like to publish a guest post on your website with a dofollow link. How much do you charge for a sponsored post? We have many clients and can send regular orders.\n\nBest' },
  { id: 'enlaces-es', de: 'Laura G. <lauracontenidos@gmail.com>', asunto: 'Colaboración con su blog', texto: 'Hola:\n\nMe gustaría publicar un artículo patrocinado en su web con un enlace dofollow. ¿Cuál es el precio por publicar un post patrocinado?\n\nGracias' },
  { id: 'app-en', de: 'Kevin <kevin@appmakers.example>', asunto: 'Mobile app development', texto: 'Hello,\n\nAre you looking for a mobile app development partner? We provide dedicated developers at $12/hour. Our team of 150+ developers can start this week.\n\nShall I send our portfolio?' },
  { id: 'listas-en', de: 'Jessica Brown <jessica@b2bdatalists.example>', asunto: 'Attendees list', texto: 'Hi,\n\nWould you be interested in acquiring the verified email list of decision makers in the retail industry? The list includes contact name, email address, phone number and company size.\n\nLet me know and I will share counts and pricing.' },
  { id: 'listas-es', de: 'Datos Empresas <ventas@basesdedatos.example>', asunto: 'Base de datos de empresas 2027', texto: 'Le ofrecemos la base de datos de empresas de España actualizada a 2027: más de 2 millones de emails verificados por sector y provincia. Aumente sus ventas desde 99 euros.' },
  { id: 'prestamo-es', de: 'Sr. Antonio Fernandez <prestamosrapidos.af@gmail.com>', asunto: 'Oferta de préstamo', texto: 'Buenos días:\n\nOfrecemos préstamos entre particulares de 5.000 a 900.000 euros con un interés del 2 %, sin aval y sin papeleo. ¿Necesita un préstamo urgente? Contacte con nosotros por WhatsApp.' },
  { id: 'prestamo-en', de: 'Capital Funding <loan.offer@outlook.com>', asunto: 'Business loan', texto: 'Good day,\n\nDo you need an urgent loan? We offer business loans and personal loans at 3% interest rate, no collateral. Apply now with the amount needed and the loan duration.' },
  { id: 'herencia-es', de: 'Abogado Michel Dupont <michel.dupont.cabinet@gmail.com>', asunto: 'Mensaje importante', texto: 'Estimado amigo:\n\nSoy el abogado de un cliente fallecido que comparte su apellido y que dejó un depósito de 8,5 millones de dólares sin herederos. Necesito su colaboración para transferir los fondos. Es una transacción confidencial y sin riesgo.' },
  { id: 'herencia-en', de: 'Mrs. Grace <mrs.grace.w@gmail.com>', asunto: 'Dear beloved', texto: 'Dear beloved,\n\nI am a widow suffering from cancer and I have decided to donate my late husband\'s funds of $7.5 million USD to you as next of kin. Kindly reply for more details.' },
  { id: 'chantaje-es', de: 'Seguridad <x91@correo-raro.example>', asunto: 'Tengo acceso a su dispositivo', texto: 'Hola:\n\nHe instalado un virus en su dispositivo y le he grabado con su cámara mientras visitaba páginas para adultos. Transfiera 1.200 euros en bitcoin a mi monedero en 48 horas o enviaré el vídeo a todos sus contactos.' },
  { id: 'chantaje-en', de: 'Hacker <anon@mailbox-x.example>', asunto: 'Your account has been hacked', texto: 'I have full access to your device. I recorded you through your webcam while you were watching adult videos. Send $1400 in bitcoin to my wallet within 48 hours or I will send the video to all your contacts.' },
  { id: 'buzon-es', de: 'Administrador de correo <soporte@webmail-aviso.example>', asunto: 'Su buzón está lleno', texto: 'Su buzón de correo ha superado el límite de almacenamiento y dejará de recibir mensajes hoy. Haga clic aquí para validar su cuenta: http://webmail-aviso.example/login' },
  { id: 'buzon-en', de: 'Mail Admin <it@mail-notice.example>', asunto: 'Password expires today', texto: 'Your mailbox password expires today. Click below to keep the same password and avoid losing access to your email account: http://mail-notice.example/keep' },
  { id: 'dominio-en', de: 'Domain Registry <asia@cn-registry.example>', asunto: 'Domain name registration', texto: 'Dear CEO,\n\nWe are a domain name registration center in Shanghai, China. We received an application from a company to register your brand as their internet keyword and domain names (.cn .com.cn .asia). Please forward this to your CEO because this is urgent.' },
  { id: 'cripto-es', de: 'Inversiones <carlos@ganar-hoy.example>', asunto: 'Gane 900 euros al día', texto: 'Hola:\n\nDescubra la plataforma de inversión en bitcoin con la que miles de españoles ganan 900 euros al día desde casa. Invierta 250 euros y multiplique su dinero con beneficios garantizados.' },
  { id: 'resenas-es', de: 'Reseñas Ya <hola@resenasya.example>', asunto: 'Consiga más reseñas', texto: '¿Quiere más clientes? Vendemos reseñas de Google de 5 estrellas para su negocio. Paquetes desde 49 euros y seguidores de Instagram reales.' },
  { id: 'insistencia-en', de: 'Emily Carter <emily.carter.web@gmail.com>', asunto: 'Re: Website issues', texto: 'Hi,\n\nJust following up on my previous email. Did you get a chance to look at it? We can improve your Google ranking and increase your website traffic. Can I send you a free audit report?' },
];

export const BUENOS: Muestra[] = [
  { id: 'cliente-seo', de: 'Rosa Vidal <rosavidal@gmail.com>', asunto: 'Posicionamiento web', texto: 'Hola:\n\nTengo una floristería y quiero que mi web salga en la primera página de Google. ¿Hacéis posicionamiento SEO? ¿Cuánto cuesta?\n\nGracias,\nRosa' },
  { id: 'cliente-presupuesto', de: 'Talleres Luna <talleresluna@hotmail.com>', asunto: 'Presupuesto página web', texto: 'Buenas tardes:\n\nHe visto vuestra web y me gustaría pedir presupuesto para rediseñar la nuestra. Tenemos dominio propio.\n\nUn saludo' },
  { id: 'cliente-no-aparece', de: 'Pedro <pedro@ferreteria-pedro.example>', asunto: 'No aparezco en Google', texto: 'Hola, desde el lunes mi página web no aparece en Google cuando busco el nombre de la ferretería. ¿Podéis mirarlo?' },
  { id: 'cliente-buzon', de: 'Ana <ana.mora@gmail.com>', asunto: 'Mi buzón está lleno', texto: 'Hola:\n\nMe sale un aviso de que mi buzón está lleno y no recibo correos. ¿Podéis ampliar el espacio? Tampoco me acuerdo de la contraseña.' },
  { id: 'cliente-phishing', de: 'Julia <julia@clinica-julia.example>', asunto: '¿Este correo es vuestro?', texto: 'Hola, me ha llegado un mensaje que dice que mi cuenta caduca. ¿Lo habéis enviado vosotros o es falso?' },
  { id: 'cliente-en', de: 'Tom Baker <tom.baker@gmail.com>', asunto: 'Website for my bar', texto: 'Hi,\n\nI own a bar in Alicante and I need a website with a menu and bookings. I came across your website and I like your work. How much would it cost?\n\nThanks,\nTom' },
  { id: 'cliente-tienda', de: 'Nuria <nuria@bisuteria-nuria.example>', asunto: 'Tienda online', texto: 'Hola:\n\n¿La tienda se puede enlazar con Instagram? También quiero saber si puedo importar las reseñas de Google que ya tengo.' },
  { id: 'cliente-app', de: 'Iván <ivan.sosa@outlook.com>', asunto: 'App para el gimnasio', texto: 'Buenos días: busco una empresa que me haga una aplicación móvil para reservar clases. ¿Es algo que hagáis?' },
  { id: 'cliente-blog', de: 'Elena <elena@viajes-elena.example>', asunto: 'Blog', texto: 'Hola, quiero publicar un artículo en mi blog y no encuentro dónde se añade un enlace. ¿Me ayudáis?' },
  { id: 'cliente-bbdd', de: 'Sergio <sergio@gestoria-sm.example>', asunto: 'Base de datos', texto: 'Hola, la aplicación da un error al conectar con la base de datos de clientes desde esta mañana. ¿Lo podéis revisar?' },
  { id: 'banco-prestamo', de: 'Gestor <gestor@banco-real.example>', asunto: 'Documentación de su préstamo', texto: 'Buenos días:\n\nLe adjunto la documentación de su préstamo para que la revise antes de la firma del jueves. El tipo de interés es el acordado.' },
  { id: 'abogada-herencia', de: 'Carmen Soler <csoler@soler-abogados.example>', asunto: 'Herencia de su tía', texto: 'Buenos días:\n\nHemos recibido del notario la escritura de la herencia de su tía. Necesito que me envíe su DNI y podamos firmar la aceptación el martes.' },
  { id: 'proveedor-factura', de: 'Facturación <facturas@hosting-serio.example>', asunto: 'Factura F-2026-1182', texto: 'Adjuntamos la factura del mes de diciembre. El cargo se realizará el día 5 en la cuenta habitual.' },
  { id: 'datos', de: 'Manuel <manuel.ortiz@gmail.com>', asunto: 'Mis datos', texto: 'Quiero saber de dónde habéis sacado mi correo y que eliminéis todos mis datos.' },
  { id: 'queja', de: 'Bar Central <barcentral@gmail.com>', asunto: 'Dejad de escribir', texto: 'No me interesa vuestra propuesta de web. No me escribáis más.' },
  { id: 'interesado', de: 'Peluquería Sol <pelusol@gmail.com>', asunto: 'Re: Una web nueva para Peluquería Sol', texto: 'Hola, me ha gustado la web que habéis preparado. ¿Cuánto cuesta al año? ¿Incluye posicionamiento en Google?' },
  { id: 'aepd', de: 'AEPD <notificaciones@aepd.es>', asunto: 'Notificación disponible', texto: 'Tiene una nueva notificación disponible en la sede electrónica. Dispone de un plazo de diez días.' },
  { id: 'colaborador', de: 'Diego <diego.foto@gmail.com>', asunto: 'Fotografía para vuestros clientes', texto: 'Hola, soy fotógrafo en Murcia. Si algún cliente vuestro necesita fotos del local, podéis contar conmigo.' },
  { id: 'cv', de: 'Lucía Prado <luciaprado@gmail.com>', asunto: 'Currículum', texto: 'Buenos días: soy diseñadora web con cinco años de experiencia y me gustaría trabajar con vosotros. Adjunto mi currículum.' },
  { id: 'seguimiento-real', de: 'Paula <paula@asesoria-paula.example>', asunto: 'Seguimiento', texto: 'Hola: te escribo por el correo que envié la semana pasada sobre el contrato. ¿Has podido verlo?' },
  { id: 'agencia-contratada', de: 'Agencia Norte <equipo@agencia-norte.example>', asunto: 'Informe SEO de diciembre', texto: 'Hola, Marta:\n\nTe adjunto el informe SEO de diciembre. Este mes hemos subido a la primera página de Google con tres palabras. Lo comentamos en la reunión del jueves.' },
  { id: 'prensa', de: 'Redacción <redaccion@diario-local.example>', asunto: 'Entrevista', texto: 'Buenos días: estamos preparando un reportaje sobre estafas por internet, desde el chantaje con bitcoin hasta los préstamos falsos, y nos gustaría entrevistarle.' },
  { id: 'propuesta-propia', de: 'Eduardo <hola@web-estudio.example>', asunto: 'Una web para Asador del Río', texto: 'Hola:\n\nSoy Eduardo. Creamos webs y soluciones para negocios y hemos preparado una propuesta para el vuestro: https://asador.example\n\nHemos revisado vuestra web actual y el menú no se lee bien en el móvil.\n\n¿La lanzamos? Podéis contestar a este correo o escribirme por WhatsApp.' },
  { id: 'reenvio-estafa', de: 'Ana <ana.mora@gmail.com>', asunto: 'Fwd: Su buzón está lleno', texto: '¿Esto es vuestro?\n\n---------- Mensaje reenviado ----------\nSu buzón de correo ha superado el límite de almacenamiento. Haga clic aquí para validar su cuenta.' },
  { id: 'victima-chantaje', de: 'Luis <luis.pena@gmail.com>', asunto: 'Ayuda', texto: 'Hola: me ha llegado un correo que dice que me han grabado con la cámara y me piden bitcoins. ¿Es verdad? ¿Tengo un virus en el ordenador?' },
  { id: 'aviso-buzon-legitimo', de: 'Correo <avisos@correo-legitimo.example>', asunto: 'Tu buzón está casi lleno', texto: 'Tu buzón ana@tienda.example ha superado el 90 % del espacio. Elimina mensajes antiguos o solicita más espacio a tu administrador.' },
  { id: 'cliente-en-seo', de: 'Kate Wood <kate@villa-rentals.example>', asunto: 'SEO question', texto: 'Hi,\n\nWe have a holiday rental website and we are not on the first page of Google. Can you help us with SEO? Please send me a quote.\n\nKate' },
];

/**
 * Escritos después de las reglas, sin ajustarlas a ellos: dicen cuánto spam
 * con otras palabras se aparta de verdad. Los `buenos` no admiten ni un fallo.
 */
export const SPAM_NUEVO: Muestra[] = [
  { id: 'n-seo-es', de: 'Carlos Vega <carlosvega.mkt@gmail.com>', asunto: 'Su web en Google', texto: 'Buenos días,\n\nSoy Carlos, consultor SEO. He echado un vistazo a vuestra página y veo que perdéis visitas porque no estáis bien posicionados. Trabajo con negocios de la zona y puedo conseguir que aparezcáis en los primeros puestos.\n\n¿Os viene bien una llamada de 10 minutos esta semana?' },
  { id: 'n-seo-en', de: 'Olivia Smith <olivia.rankexpert@gmail.com>', asunto: 'Quick question', texto: 'Hello Website Owner,\n\nWould you like to be found on Google by more customers? Your site has several technical errors that hurt its ranking. We fix them and bring you to page 1.\n\nReply with your phone number and best time to call.' },
  { id: 'n-seo-en-2', de: 'Digital Team <pooja@webgrowth.example>', asunto: 'Proposal for your website', texto: 'Dear Sir/Madam,\n\nWe are an India based company offering SEO, SMO, PPC and web development services at very affordable cost. Kindly share your requirement and target keywords so that we can send you the details.' },
  { id: 'n-web-es', de: 'Diseño Rápido <info@disenorapido.example>', asunto: 'Renueve su página web', texto: 'Estimados señores:\n\nCreamos páginas web modernas para empresas desde 150 euros. Hemos visto que la suya está anticuada. Solicite su propuesta sin compromiso.' },
  { id: 'n-app-en', de: 'Arjun <arjun@codefactory.example>', asunto: 'Outsource your development', texto: 'Hi,\n\nWe are an offshore software company with 12 years of experience in PHP, Laravel, React and mobile apps. Hire our developers on hourly or monthly basis. Can we schedule a quick call this week?' },
  { id: 'n-enlaces', de: 'Mark Allen <mark@contentplacements.example>', asunto: 'Link insertion', texto: 'Hey,\n\nDo you accept link insertions or guest posts? We have a budget and can pay via PayPal. Please send me your price for a permanent dofollow backlink.' },
  { id: 'n-listas', de: 'Megan <megan@targetleads.example>', asunto: 'Healthcare contacts', texto: 'Hello,\n\nWe have a fresh database of 45,000 healthcare professionals with direct emails and phone numbers. Would you like to see a sample file?' },
  { id: 'n-prestamo', de: 'Finanzas <credito.facil@hotmail.com>', asunto: '¿Necesita dinero?', texto: 'Hola:\n\n¿Necesita financiación rápida y ha sido rechazado por el banco? Le concedemos un crédito de hasta 50.000 euros al 3 % en 24 horas, sin aval. Escríbanos hoy.' },
  { id: 'n-loteria', de: 'Loteria Internacional <claims@euro-lottery.example>', asunto: 'WINNING NOTIFICATION', texto: 'Congratulations! Your email address has won 850,000 euros in our international lottery draw. Contact our claims agent with your full name, address and phone number to receive your prize.' },
  { id: 'n-herencia', de: 'Barr. John Mensah <barr.mensah@gmail.com>', asunto: 'Confidential', texto: 'Attention,\n\nI am the personal attorney to a deceased client who died without a will and left the sum of $12.3 million in a bank. I seek your consent to present you as the beneficiary.' },
  { id: 'n-chantaje', de: 'Unknown <y7@some-host.example>', asunto: 'Pay attention', texto: 'Your computer was infected with my trojan. I turned on your camera and made a video of you. If you do not want your friends to see it, pay 950 USD in BTC to this wallet. You have 2 days.' },
  { id: 'n-buzon', de: 'Soporte IT <notificacion@correo-it.example>', asunto: 'Mensajes retenidos', texto: 'Tiene 6 mensajes retenidos por falta de espacio. Su contraseña caducará en 24 horas. Pulse en el siguiente enlace para verificar su cuenta y liberar los mensajes: http://correo-it.example/v' },
  { id: 'n-cripto', de: 'Trading Club <club@pro-trading.example>', asunto: 'Su primera inversión', texto: 'Nuestro robot de trading consigue un 30 % de rentabilidad mensual garantizada. Empiece con 200 euros y retire sus ganancias cuando quiera.' },
  { id: 'n-seguidores', de: 'Social Boost <hi@socialboost.example>', asunto: 'Instagram', texto: 'Hi! Get 5,000 real Instagram followers for only $29. Instant delivery, no password needed. Order now.' },
  { id: 'n-traduccion', de: 'Lin <lin@factory-export.example>', asunto: 'Led screen manufacturer', texto: 'Dear friend,\n\nThis is Lin from Shenzhen. We are a professional manufacturer of LED screens since 2008 with good quality and competitive price. Please let me know if you need our catalogue.' },
];

export const BUENOS_NUEVO: Muestra[] = [
  { id: 'n-b-duda-seo', de: 'Marcos <marcos@pizzeria-mm.example>', asunto: 'Duda', texto: 'Hola, un consultor me ofrece posicionar mi web en la primera página de Google por 300 euros al mes. ¿Merece la pena o lo hacéis vosotros?' },
  { id: 'n-b-presupuesto-pedido', de: 'Imprenta Sur <ventas@imprenta-sur.example>', asunto: 'Presupuesto de tarjetas', texto: 'Buenos días:\n\nTe envío el presupuesto de las tarjetas que pediste ayer por teléfono. Podemos entregarlas el viernes. Paquetes desde 40 euros.' },
  { id: 'n-b-en-boda', de: 'Sarah Lee <sarah.lee@outlook.com>', asunto: 'Wedding venue', texto: 'Hi,\n\nI found your website and we would love to celebrate our wedding at your restaurant. Can I send you the list of guests and could you share your price list?' },
  { id: 'n-b-credito', de: 'Pilar <pilar@asesoria-pilar.example>', asunto: 'Crédito ICO', texto: 'Hola, el banco nos concede el crédito al 3 % pero pide un aval. Te paso el borrador para que lo revises.' },
  { id: 'n-b-contrasena', de: 'Raúl <raul@taller-raul.example>', asunto: 'Contraseña caducada', texto: 'Hola: el correo me dice que la contraseña ha caducado y no puedo entrar. ¿Me ayudáis a verificar mi cuenta?' },
  { id: 'n-b-gestoria', de: 'Gestoría <info@gestoria-real.example>', asunto: 'Modelo 303', texto: 'Hola: os recordamos que el plazo termina el 30 de enero. Necesitamos las facturas y el listado de clientes para el modelo 347.' },
  { id: 'n-b-wordpress', de: 'Olga <olga@academia-olga.example>', asunto: 'Mi web', texto: 'He visitado vuestra página y quería saber si hacéis diseño web para academias. ¿El precio incluye el posicionamiento y las redes?' },
  { id: 'n-b-evento', de: 'Feria <organizacion@feria-comercio.example>', asunto: 'Lista de asistentes', texto: 'Hola: adjuntamos la lista de asistentes a la mesa del jueves, como nos pedisteis. Confirmad si falta alguien.' },
  { id: 'n-b-desarrollador', de: 'Tim Novak <tim@agency-partner.example>', asunto: 'Staging site', texto: 'Hi,\n\nI checked your website this morning and the staging deployment is ready. We have fixed the SEO tags you asked for. Let me know when we can publish.' },
  { id: 'n-b-notaria', de: 'Notaría <notaria@notaria-real.example>', asunto: 'Cita', texto: 'Le confirmamos la cita del martes a las 10 para la firma del préstamo hipotecario de 120.000 euros al 2,1 %.' },
  { id: 'n-b-seguridad', de: 'Banco <avisos@banco-real.example>', asunto: 'Nuevo inicio de sesión', texto: 'Se ha iniciado sesión en tu cuenta desde un dispositivo nuevo. Si no has sido tú, llama al teléfono de tu tarjeta.' },
  { id: 'n-b-reserva', de: 'Klaus Weber <klaus.weber@gmail.com>', asunto: 'Booking', texto: 'Hello, we are a group of 12 and we want to book two rooms from May 3 to May 7. How much do you charge for an extra bed?' },
];

/**
 * Escritos al final y sin tocar ya las reglas: la medida honrada de cuánto
 * spam con palabras nuevas se aparta. No se amplían las reglas para que salgan todos.
 */
export const SPAM_RESERVA: Muestra[] = [
  { id: 'r-seo-es', de: 'Irene Campos <irene.posiciona@gmail.com>', asunto: 'Más clientes desde internet', texto: 'Hola, buenos días:\n\nMe dedico a mejorar la presencia de negocios locales en Google. Al buscar vuestro servicio he visto que la competencia sale por delante. Os puedo preparar un estudio sin coste.\n\n¿A quién se lo envío?' },
  { id: 'r-seo-en', de: 'Jack Turner <jack.turner.digital@gmail.com>', asunto: 'Your website', texto: 'Hi,\n\nYour website looks great, but it is hard to find on Google. We can improve your ranking for your main keywords. Would you like a free website audit?' },
  { id: 'r-seo-en-2', de: 'Neha <neha@seohub.example>', asunto: 'SEO packages', texto: 'Hello Business Owner,\n\nWe provide on-page and off-page SEO, 100 backlinks per month and weekly reports. Can we send you our packages and prices?' },
  { id: 'r-web-en', de: 'Daniel <daniel@pixelcraft.example>', asunto: 'New design', texto: 'Hey there,\n\nI am a freelance web designer. Your current site is outdated and not mobile friendly. I can redesign it for a very reasonable price. Interested?' },
  { id: 'r-enlaces', de: 'Editorial <editor@casino-media.example>', asunto: 'Advertising', texto: 'Good day,\n\nHow much would you charge to place an article with a link to our casino partner on your site? We pay in advance.' },
  { id: 'r-listas', de: 'Karen <karen@datapros.example>', asunto: 'Expo 2027', texto: 'Hi,\n\nI wanted to check if you would like to purchase the attendee list of Expo 2027. 18,300 contacts with emails and mobile numbers. Reply for cost.' },
  { id: 'r-prestamo', de: 'Marie Laurent <marie.laurent.credit@gmail.com>', asunto: 'Crédito rápido', texto: 'Hola, soy una particular que concede préstamos a personas serias. De 3.000 a 500.000 euros, interés del 2 % anual. Contácteme por correo para más información.' },
  { id: 'r-herencia', de: 'Mr. Ahmed <ahmed.bank@outlook.com>', asunto: 'Business proposal', texto: 'Greetings,\n\nI work in a bank and I have a business proposal worth 15 million dollars that will benefit both of us. The owner of the account died with no next of kin. Reply for details.' },
  { id: 'r-chantaje', de: 'Aviso <z@otro-host.example>', asunto: 'Último aviso', texto: 'Conozco tu contraseña. Entré en tu ordenador hace meses y tengo un vídeo tuyo que no querrás que vea tu familia. Envía 800 euros en bitcoin a esta cartera antes de dos días.' },
  { id: 'r-buzon', de: 'Postmaster <admin@mail-quota.example>', asunto: 'Storage alert', texto: 'Your mailbox is 98% full and incoming messages will be rejected. Click here to increase your storage quota and verify your account.' },
  { id: 'r-cripto', de: 'Broker <broker@fx-now.example>', asunto: 'Double your money', texto: 'Invest in Bitcoin with our experts. Earn up to $3,000 weekly with guaranteed returns. Open your account today.' },
  { id: 'r-vario', de: 'Ventas <promo@telefonia-ip.example>', asunto: 'Ahorre en telefonía', texto: 'Estimado cliente: reduzca un 40 % su factura de teléfono con nuestra centralita virtual. Contrate este mes y llévese dos terminales de regalo.' },
];

export const BUENOS_RESERVA: Muestra[] = [
  { id: 'r-b-hotel', de: 'Hotel Mar <recepcion@hotel-mar.example>', asunto: 'Cambiar de agencia', texto: 'Buenos días: ahora nos lleva la web y el SEO otra agencia y queremos cambiar. ¿Podéis enviarnos vuestras tarifas y ejemplos de trabajos?' },
  { id: 'r-b-en', de: 'Mike Ross <mike@surf-school.example>', asunto: 'Mobile app', texto: 'Hi, we are a surf school in Cádiz and we are looking for developers to build a mobile app for bookings. Could you send us a proposal?' },
  { id: 'r-b-resenas', de: 'Carla <carla@estetica-carla.example>', asunto: 'Reseñas de Google', texto: 'Hola, me gustaría publicar en la web las reseñas de Google que tengo. ¿Se puede? Hemos visto que otras webs las enseñan.' },
  { id: 'r-b-ingles', de: 'Hannah <hannah@importer.example>', asunto: 'Order 4471', texto: 'Hello, thank you for your order. We can send the price list for next year in January. The database of products is attached.' },
  { id: 'r-b-asesor', de: 'Asesoría Gil <gil@asesoria-gil.example>', asunto: 'Préstamo entre socios', texto: 'Hola: para el préstamo entre particulares que comentamos hay que presentar el modelo 600. Te preparo el contrato sin interés.' },
  { id: 'r-b-soporte', de: 'Javier <javier@electro-j.example>', asunto: 'Correo lleno', texto: 'Hola: he superado el límite de almacenamiento del correo. He hecho clic en verificar mi cuenta y no ha pasado nada. ¿Era un correo falso?' },
  { id: 'r-b-socio', de: 'Estudio Gráfico <hola@estudio-g.example>', asunto: 'Trabajo conjunto', texto: 'Hola: somos un estudio gráfico de Burgos. Hemos hecho el logotipo de un cliente que os quiere contratar la web. ¿Hablamos esta semana?' },
  { id: 'r-b-factura', de: 'SEO Tools <billing@seo-tools.example>', asunto: 'Your invoice', texto: 'Hi, your monthly subscription has been renewed. Your invoice for December is attached. You can manage your plan in your account settings.' },
  { id: 'r-b-prueba', de: 'Noelia <noelia@panaderia-n.example>', asunto: 'Seguidores', texto: 'Hola: he ganado muchos seguidores en Instagram y quiero poner el enlace en la web. También me gustaría publicar un artículo cada mes.' },
  { id: 'r-b-inversor', de: 'Alberto <alberto@gestion-ab.example>', asunto: 'Mi inversión', texto: 'Hola: he invertido 5.000 euros en bitcoin y no sé cómo declararlo. ¿Tu asesor lleva estos temas?' },
];

/** Lo que reciben los clientes en su trabajo y se parece a una estafa o a una venta (revisión de Ciberseguridad, 26-12-2026). */
export const BUENOS_DE_CLIENTES: Muestra[] = [
  { id: 'c-despacho-herencia', de: 'Amalia Ríos <amalia.rios@gmail.com>', asunto: 'Consulta', texto: 'Buenas tardes:\n\nMi difunto marido dejó una nave valorada en 1,5 millones de euros y mis hijos no se ponen de acuerdo. ¿Pueden darme cita?' },
  { id: 'c-despacho-sin-herederos', de: 'Notaría <oficial@notaria-real.example>', asunto: 'Expediente', texto: 'El causante murió sin herederos y el caudal es de 2,3 millones de euros. Le remito la nota para transferir los fondos al juzgado.' },
  { id: 'c-proveedor-financia', de: 'Maquinaria Vega <ventas@maquinaria-vega.example>', asunto: 'Horno nuevo', texto: 'Buenos días:\n\nLe adjunto la oferta del horno. Ofrecemos financiación a 12 meses al 0 % y sin aval. El transporte está incluido.' },
  { id: 'c-banco-credito', de: 'Oficina <oficina@banco-real.example>', asunto: 'Circulante', texto: 'Como hablamos, le ofrecemos un crédito de 30.000 euros al 4 % sin avales. Si le encaja, firmamos el jueves.' },
  { id: 'c-informatica-contrasena', de: 'Informática <sistemas@grupo-real.example>', asunto: 'Su contraseña caduca', texto: 'Su contraseña caduca en 5 días. Haga clic en el portal interno para verificar su identidad y cambiarla. Informática, extensión 204.' },
  { id: 'c-it-en', de: 'IT Desk <it@group-real.example>', asunto: 'Mailbox', texto: 'Your mailbox is almost full. Click the portal link to increase your storage or archive old messages. IT Desk, ext. 204.' },
  { id: 'c-comprador-web', de: 'Clínica Norte <gerencia@clinica-norte.example>', asunto: 'Nueva web', texto: 'Hola: he visto vuestra web. Somos una empresa de fisioterapia y queremos mejorar el posicionamiento en Google. ¿Nos enviáis un presupuesto sin compromiso?' },
  { id: 'c-comprador-seguidores', de: 'Bodega <info@bodega-real.example>', asunto: 'Redes', texto: 'Hemos visto vuestro trabajo. Somos una empresa familiar, tenemos pocos seguidores y nos gustaría contratar a una agencia. ¿Cuánto cobráis?' },
  { id: 'c-comprador-en', de: 'Lars <lars@nordic-real.example>', asunto: 'Web project', texto: 'Hi, I came across your website. We are a small company and we need web design and SEO. Can you send us your price list? A quick call works too.' },
  { id: 'c-lista-contactos', de: 'Congreso <secretaria@congreso-real.example>', asunto: 'Attendees', texto: 'Hello, could you share the updated contact list for the meeting? Our list of 120 guests has names, emails and phone numbers.' },
  { id: 'c-lista-ofrecida', de: 'Asociación <info@asociacion-real.example>', asunto: 'Socios', texto: 'Disponemos de un listado con los correos de los socios. Se lo enviamos el lunes para la convocatoria.' },
  { id: 'c-sorteo-tienda', de: 'Tienda <hola@tienda-real.example>', asunto: 'Has ganado', texto: 'Congratulations, you have won our Christmas raffle. Claim your prize at the shop before January 10.' },
  { id: 'c-poliza', de: 'Correduría <info@correduria-real.example>', asunto: 'Su póliza', texto: 'Su seguro de ahorro tiene beneficios garantizados del 1,8 % anual. Le envío el certificado para la declaración.' },
  { id: 'c-marca-china', de: 'Marcas <marcas@despacho-real.example>', asunto: 'Registro en China', texto: 'Your brand name is free in class 25. The shop uses tienda-real.cn and the certificate will arrive in March.' },
  { id: 'c-estafa-contada', de: 'Rosa <rosa@taller-real.example>', asunto: '¿Es verdad?', texto: 'Me ha llegado esto: «Ofrecemos préstamos entre particulares al 2 %, sin aval y sin papeleo». ¿Es una estafa?' },
];
