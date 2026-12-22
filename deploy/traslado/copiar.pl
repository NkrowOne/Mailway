#!/usr/bin/perl
# Copia el correo de otro proveedor al buzón de Mailway con imapsync. Pide el
# trabajo al panel (server/src/modules/trasladocopia.ts), hace una copia cada
# vez y da cuenta de ella.
#
#   - Las contraseñas solo están en memoria: llegan en la respuesta del panel y
#     pasan a imapsync en un fichero sin nombre de /tmp, que es memoria (tmpfs).
#     Nunca van en los argumentos de una orden ni en una variable de entorno.
#   - Lo que escriben imapsync y los servidores se lee para sacar cifras y no se
#     guarda ni se registra: puede llevar nombres de carpetas, y el servidor de
#     origen puede repetir en un error lo que ha recibido.
#   - En el origen solo se lee: sin --delete1 ni --expunge1, y los mensajes se
#     piden con BODY.PEEK, que no los marca como leídos.
#   - Avisa al panel cada pocos segundos. Si el traslado se ha cancelado, ha
#     vencido o el panel no responde, detiene la copia.
use strict;
use warnings;
use HTTP::Tiny;
use IO::Handle;
use IO::Select;
use IO::Socket::INET;
use IO::Socket::SSL qw(SSL_VERIFY_PEER);
use JSON::PP;
use POSIX qw(WNOHANG);

$| = 1;

my $ENLACE       = '/run/traslado';
my $AQUI         = '/opt/traslado';
my $SENAL        = '/tmp/vivo';
my $PUERTO_PANEL = 4100;
my $PUERTO_MOTOR = 2993;
my $PUERTO_ORIGEN = 1993;

my $CADA_AVISO = 15;
# Menos que el plazo con el que el panel da la copia por detenida (3 minutos):
# cuando otra pueda empezar, esta ya no escribe.
my $MAX_SIN_PANEL = 90;

my $token = delete $ENV{MAILWAY_TRASLADO_TOKEN} // q{};
length $token >= 32 or die "Falta MAILWAY_TRASLADO_TOKEN.\n";

my $http = HTTP::Tiny->new( timeout => 30, verify_SSL => 1, max_redirect => 0 );
my @puentes;
my $copia;    # Proceso de imapsync en marcha.

sub registrar { my @hora = gmtime; printf "%s %s\n", POSIX::strftime( '%Y-%m-%dT%H:%M:%SZ', @hora ), "@_"; return }

sub dar_senal {
    open my $f, '>', $SENAL or return;
    close $f;
    return;
}

# Escucha en 127.0.0.1 (el contenedor no tiene más red) y lleva cada conexión a su socket.
sub abrir_puente {
    my ( $puerto, $socket, $ip ) = @_;
    my $orden = join q{ }, '/usr/bin/perl', "$AQUI/puente.pl", "$ENLACE/$socket.sock", ( defined $ip ? $ip : () );
    my $pid = fork // die "No se puede crear un proceso.\n";
    if ( !$pid ) {
        setpgrp;
        open STDERR, '>', '/dev/null';
        { exec '/usr/bin/ncat', '-l', '-k', '--exec', $orden, '127.0.0.1', $puerto }
        POSIX::_exit(1);
    }
    for ( 1 .. 50 ) {
        my $s = IO::Socket::INET->new( Listen => 1, LocalAddr => '127.0.0.1', LocalPort => $puerto, ReuseAddr => 0 );
        last if !$s;    # Ocupado: ncat ya escucha.
        close $s;
        select undef, undef, undef, 0.1;
    }
    return $pid;
}

sub detener {
    my ($pid) = @_;
    return if !$pid;
    kill 'TERM', -$pid;
    for ( 1 .. 50 ) {
        return if waitpid( $pid, WNOHANG ) != 0;
        select undef, undef, undef, 0.1;
    }
    kill 'KILL', -$pid;
    waitpid $pid, 0;
    return;
}

# Respuesta del panel, o undef si no contesta o no la acepta.
sub panel {
    my ( $ruta, $datos ) = @_;
    my $r = $http->post(
        "http://127.0.0.1:$PUERTO_PANEL/api/interno/traslado/$ruta",
        {   headers => { 'content-type' => 'application/json', 'x-mailway-token' => $token },
            content => encode_json( $datos // {} ),
        }
    );
    return if !$r->{success};
    return eval { decode_json( $r->{content} ) };
}

# Antes de imapsync: ¿responde el servidor y es suyo el certificado? imapsync
# no distingue bien un caso del otro.
sub comprobar_origen {
    my ($host) = @_;
    my $s = IO::Socket::INET->new( PeerAddr => '127.0.0.1', PeerPort => $PUERTO_ORIGEN, Timeout => 30 )
        or return 'conexion';
    my $fallo;
    eval {
        local $SIG{ALRM} = sub { die "tiempo\n" };
        alarm 45;
        if (!IO::Socket::SSL->start_SSL(
                $s,
                SSL_verify_mode     => SSL_VERIFY_PEER,
                SSL_verifycn_name   => $host,
                SSL_verifycn_scheme => 'imap',
                SSL_hostname        => $host,
            )
            )
        {
            $fallo = $IO::Socket::SSL::SSL_ERROR =~ /certificate verify failed|hostname verification failed/i
                ? 'certificado'
                : 'conexion';
        }
        else {
            my $saludo = <$s> // q{};
            $fallo = 'conexion' if $saludo !~ /^\*\s+OK/i;
        }
        alarm 0;
        1;
    } or $fallo = 'conexion';
    alarm 0;
    close $s;
    return $fallo;
}

# Fichero abierto y ya sin nombre: solo lo alcanza quien hereda su descriptor
# y desaparece con él. imapsync solo lee la contraseña de un fichero normal: con
# una tubería sigue adelante con la contraseña vacía.
sub fichero_sin_nombre {
    my ($texto) = @_;
    utf8::encode($texto);
    open my $f, '+>', undef or die "No se puede escribir en /tmp.\n";
    print {$f} "$texto\n";
    $f->flush;
    return $f;
}

# Arranca imapsync y devuelve su proceso y su salida.
sub arrancar {
    my ($e) = @_;
    my @claves = map { fichero_sin_nombre($_) } $e->{origen}{clave}, $e->{destino}{clave};
    my @usuarios = map { my $u = $_; utf8::encode($u); $u } $e->{origen}{usuario}, $e->{destino}{usuario};
    pipe my $lee, my $escribe or die "No se puede crear una tubería.\n";
    my $pid = fork // die "No se puede crear un proceso.\n";
    if ( !$pid ) {
        setpgrp;
        for my $f (@claves) { fcntl $f, POSIX::F_SETFD(), 0 }
        open STDIN,  '<',  '/dev/null';
        open STDOUT, '>&', $escribe;
        open STDERR, '>&', $escribe;
        my $h = $e->{origen}{host};
        my @orden = (
            '/usr/bin/imapsync',
            '--host1', '127.0.0.1', '--port1', $PUERTO_ORIGEN, '--ssl1',
            '--sslargs1', 'SSL_verify_mode=1', '--sslargs1', "SSL_verifycn_name=$h",
            '--sslargs1', 'SSL_verifycn_scheme=imap', '--sslargs1', "SSL_hostname=$h",
            '--user1', $usuarios[0], '--passfile1', '/proc/self/fd/' . fileno( $claves[0] ),
            '--host2', '127.0.0.1', '--port2', $PUERTO_MOTOR, '--ssl2',
            '--sslargs2', 'SSL_verify_mode=0',
            '--user2', $usuarios[1], '--passfile2', '/proc/self/fd/' . fileno( $claves[1] ),
            # Carpetas con otro nombre en cada idioma (Enviados, Sent…) y
            # mensajes sin Message-Id, que sin --addheader no se copian.
            '--automap', '--addheader', '--syncinternaldates',
            '--timeout1', '120', '--timeout2', '120', '--errorsmax', '500',
            '--nofoldersizesatend', '--noid', '--nolog', '--noreleasecheck', '--nomodulesversion', '--tmpdir', '/tmp',
        );
        { exec @orden }
        POSIX::_exit(1);
    }
    close $escribe;
    close $_ for @claves;
    return ( $pid, $lee );
}

sub leer_linea {
    my ( $c, $linea ) = @_;
    if ( $linea =~ /^Host1 Nb messages:\s+(\d+) messages/ ) { $c->{origen} //= $1 + 0 }
    elsif ( $linea =~ /^msg .+ copied to / )                                 { $c->{copiando}++ }
    elsif ( $linea =~ /^Messages transferred\s+: (\d+)/ )                    { $c->{copiados}   = $1 + 0 }
    elsif ( $linea =~ /^Messages skipped\s+: (\d+)/ )                        { $c->{ya_estaban} = $1 + 0 }
    elsif ( $linea =~ /^Messages found duplicate on host1\s+: (\d+)/ )       { $c->{repetidos}  = $1 + 0 }
    return;
}

# Código de salida de imapsync → resultado para el panel.
my %RESULTADO = (
    0   => 'copiado',
    # Copia completa con algún mensaje o carpeta que no se ha podido copiar.
    ( map { $_ => 'copiado' } 111, 114 .. 117, 119 .. 121 ),
    16  => 'credenciales', 161 => 'credenciales',
    113 => 'espacio',
    # Conexión perdida a medias o destino sin respuesta: se vuelve a intentar.
    ( map { $_ => 'interrumpido' } 10, 12, 101, 102, 162 ),
);

sub copiar {
    my ($e) = @_;
    my %c = ( origen => undef, copiando => 0 );
    my $turno = $e->{turno};
    my $informar = sub {
        my ($resultado) = @_;
        my $hechos = $c{copiados};
        # Los repetidos y los que ya estaban de una copia anterior están en el destino.
        my $en_destino = defined $hechos ? $hechos + ( $c{ya_estaban} // 0 ) + ( $c{repetidos} // 0 ) : $c{copiando};
        if ( defined $c{origen} && $en_destino > $c{origen} ) { $en_destino = $c{origen} }
        my $faltan = defined $c{origen} ? $c{origen} - $en_destino : 0;
        registrar("Copia terminada: $resultado; $en_destino copiados, $faltan sin copiar.");
        my %datos = ( turno => $turno, origen => $c{origen}, copiados => $en_destino, sinCopiar => $faltan, resultado => $resultado );
        for my $intento ( 1 .. 5 ) {
            return if panel( 'resultado', \%datos );
            sleep 5;
        }
        registrar('El panel no ha recibido el resultado.');
        return;
    };

    # El nombre y la dirección los ha comprobado el panel. Aquí van a la línea
    # de una orden: solo se admiten los caracteres que pueden tener.
    if ( $e->{origen}{ip} !~ /\A[0-9a-fA-F:.]+\z/ || $e->{origen}{host} !~ /\A[a-z0-9.-]+\z/i ) {
        return $informar->('conexion');
    }
    registrar('Copia iniciada.');
    my $puente = abrir_puente( $PUERTO_ORIGEN, 'internet', $e->{origen}{ip} );
    push @puentes, $puente;
    if ( my $fallo = comprobar_origen( $e->{origen}{host} ) ) {
        detener( pop @puentes );
        return $informar->($fallo);
    }

    ( $copia, my $salida ) = arrancar($e);
    delete $e->{origen};
    delete $e->{destino};
    my $lecturas = IO::Select->new($salida);
    my ( $resto, $aviso, $contacto, $seguir ) = ( q{}, 0, time, 1 );
    while ($seguir) {
        if ( $lecturas->can_read(2) ) {
            my $n = sysread $salida, $resto, 65_536, length $resto;
            last if !$n;
            while ( $resto =~ s/^([^\n]*)\n// ) { leer_linea( \%c, $1 ) }
            # Una línea sin fin no puede llenar la memoria.
            $resto = q{} if length $resto > 1_000_000;
        }
        next if time - $aviso < $CADA_AVISO;
        $aviso = time;
        dar_senal();
        my $copiados = $c{copiando};
        if ( defined $c{origen} && $copiados > $c{origen} ) { $copiados = $c{origen} }
        if ( my $r = panel( 'progreso', { turno => $turno, origen => $c{origen}, copiados => $copiados } ) ) {
            $contacto = time;
            $seguir = 0 if !$r->{seguir};
        }
        elsif ( time - $contacto > $MAX_SIN_PANEL ) {
            $seguir = 0;
        }
    }
    my $codigo;
    if ($seguir) {
        waitpid $copia, 0;
        $codigo = $? & 127 ? -1 : $? >> 8;
    }
    else {
        detener($copia);
    }
    undef $copia;
    close $salida;
    detener( pop @puentes );
    if ( !$seguir ) {
        registrar('Copia detenida: el traslado ya no está en curso o el panel no responde.');
        return $informar->('interrumpido');
    }
    my $resultado = $RESULTADO{$codigo} // ( $codigo < 0 ? 'interrumpido' : 'otro' );
    # Sin las cifras finales no se puede afirmar que la copia haya acabado.
    $resultado = 'interrumpido' if $resultado eq 'copiado' && !( defined $c{copiados} && defined $c{origen} );
    registrar("imapsync ha terminado con el código $codigo.") if $codigo != 0;
    return $informar->($resultado);
}

sub salir {
    detener($copia);
    detener($_) for @puentes;
    exit 0;
}
$SIG{TERM} = \&salir;
$SIG{INT}  = \&salir;

push @puentes, abrir_puente( $PUERTO_PANEL, 'panel' ), abrir_puente( $PUERTO_MOTOR, 'motor' );
registrar('Traslado de correo en marcha.');
my $sin_panel = 0;
while (1) {
    dar_senal();
    my $r = panel('turno');
    if ( !$r != $sin_panel ) {
        $sin_panel = !$r;
        registrar( $sin_panel ? 'El panel no responde o no admite el secreto.' : 'Conectado con el panel.' );
    }
    if ( $r && $r->{encargo} ) { copiar( $r->{encargo} ) }
    else                       { sleep $CADA_AVISO }
}
