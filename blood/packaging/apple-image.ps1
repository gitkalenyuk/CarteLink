# Windows-side structural checks on ZIP bytes. The Mac jobs verify the actual
# signature with codesign and launch the extracted binary on each requested CPU.
function Get-CarteAppleWord([byte[]]$Data, [int]$At) {
    # The fat header and fat_arch records are in network byte order.
    return ([long]$Data[$At] -shl 24) -bor ([long]$Data[$At+1] -shl 16) -bor
        ([long]$Data[$At+2] -shl 8) -bor [long]$Data[$At+3]
}

function Test-CarteAppleSlice([byte[]]$Data, [long]$Start, [long]$Size, [long]$Cpu, [long]$Subtype) {
    # Generic x86_64 and arm64 both use little-endian mach_header_64.
    if ($Size -lt 32 -or $Start -lt 0 -or $Start + $Size -gt $Data.LongLength -or
        [BitConverter]::ToUInt32($Data,$Start) -ne 4277009103L -or
        [BitConverter]::ToUInt32($Data,$Start+4) -ne $Cpu -or
        ([BitConverter]::ToUInt32($Data,$Start+8) -band 0x7fffffff) -ne ($Subtype -band 0x7fffffff) -or
        [BitConverter]::ToUInt32($Data,$Start+12) -ne 2) {
        throw 'Expected an executable Apple Silicon or Intel Mach-O matching the selected architecture.'
    }
    # The linker can set CPU_SUBTYPE_LIB64 in the Intel executable even
    # when the enclosing fat_arch represents the generic subtype as 3.
    if ($Cpu -eq 0x0100000c -and [BitConverter]::ToUInt32($Data,$Start+8) -ne 0) {
        throw 'Expected a generic Apple Silicon slice.'
    }
    $count = [BitConverter]::ToUInt32($Data,$Start+16)
    $pos = $Start + 32
    $limit = $pos + [long][BitConverter]::ToUInt32($Data,$Start+20)
    if ($count -lt 3 -or $count -gt 1024 -or $limit -gt $Start + $Size) { throw 'Invalid Mach-O command table.' }
    $main = $null
    $signature = $null
    $deployment = $false
    for ($i=0; $i -lt $count; $i++) {
        if ($pos + 8 -gt $limit) { throw 'Truncated Mach-O command.' }
        $command = [BitConverter]::ToUInt32($Data,$pos)
        $length = [BitConverter]::ToUInt32($Data,$pos+4)
        if ($length -lt 8 -or ($length % 8) -ne 0 -or $pos + $length -gt $limit) {
            throw 'Invalid Mach-O command length.'
        }
        if ($command -eq 0x32) { # LC_BUILD_VERSION
            if ($deployment -or $length -lt 24 -or [BitConverter]::ToUInt32($Data,$pos+8) -ne 1 -or
                [BitConverter]::ToUInt32($Data,$pos+12) -ne 0x000f0000) { throw 'Expected deployment target macOS 15.0.' }
            $deployment = $true
        } elseif ($command -eq 2147483688L) { # LC_MAIN
            if ($null -ne $main -or $length -ne 24) { throw 'Unexpected Mach-O entry point.' }
            $main = [BitConverter]::ToUInt64($Data,$pos+8)
        } elseif ($command -eq 0x1d) { # LC_CODE_SIGNATURE
            if ($null -ne $signature -or $length -ne 16) { throw 'Unexpected signature record.' }
            $signature = [long][BitConverter]::ToUInt32($Data,$pos+8)
            $bytes = [long][BitConverter]::ToUInt32($Data,$pos+12)
            if ($bytes -lt 12 -or $signature + $bytes -gt $Size) { throw 'Invalid signature bounds.' }
        }
        $pos += $length
    }
    if ($pos -ne $limit -or !$deployment -or $null -eq $main -or $null -eq $signature -or
        $main -lt ($limit - $Start) -or $main -ge $signature) { throw 'Incomplete Mach-O executable structure.' }
}

function Test-CarteAppleProgram([byte[]]$Data, [string]$Target) {
    if ($Target -ceq 'arm64') {
        Test-CarteAppleSlice $Data 0 $Data.LongLength 0x0100000c 0
        return
    }
    # lipo -create uses the 32-bit offset format for this size-limited ZIP.
    if ($Target -cne 'universal' -or $Data.Length -lt 48 -or
        (Get-CarteAppleWord $Data 0) -ne 3405691582L -or (Get-CarteAppleWord $Data 4) -ne 2) {
        throw 'Expected a universal Mach-O with exactly two slices.'
    }
    $seen = [Collections.Generic.HashSet[long]]::new()
    $previousStart = 0L
    $previousEnd = 0L
    foreach ($at in 8,28) {
        $cpu = Get-CarteAppleWord $Data $at
        $subtype = Get-CarteAppleWord $Data ($at+4)
        $start = Get-CarteAppleWord $Data ($at+8)
        $size = Get-CarteAppleWord $Data ($at+12)
        $align = Get-CarteAppleWord $Data ($at+16)
        $arm = $cpu -eq 0x0100000c -and $subtype -eq 0
        $intel = $cpu -eq 0x01000007 -and ($subtype -band 0x7fffffff) -eq 3
        if ((!$arm -and !$intel) -or !$seen.Add($cpu)) { throw 'Expected one generic slice for each Mac architecture.' }
        if ($start -lt 48 -or $size -lt 32 -or $start + $size -gt $Data.LongLength -or
            $align -gt 30 -or $start % (1L -shl $align) -ne 0 -or
            ($start -lt $previousEnd -and $start + $size -gt $previousStart)) { throw 'Invalid universal slice range.' }
        Test-CarteAppleSlice $Data $start $size $cpu $subtype
        $previousStart = $start
        $previousEnd = $start + $size
    }
}
