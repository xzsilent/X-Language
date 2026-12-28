
# X++ Language Support

**Plugin version:** 0.3.8  
**X++ runtime:** 0.3.7  
**Developer:** xzsilent 
**Language Extension:** `.xo`

---

## English

### Overview
X++ Language Support brings X++ directly to Acode, allowing developers to write and execute X++ programs.

### Features
- X++ syntax highlighting.
- Intelligent autocomplete.
- `.xo` file support.
- Dedicated X++ console.
- Inline input and output.
- Core module support.

### Compatibility
Acode 1.12.0 (version code 970) or later, with a WebView supporting module workers and WebAssembly. The X++ compiler is bundled locally.

### Getting Started
1. Install X++ Language Support in Acode.
2. Create a new file with the `.xo` extension.
3. Write your X++ program.
4. Open the .xo file and tap Acode’s Run button. Alternatively, open the command palette and select **X++: Run current file**.
5. View the results in the dedicated X++ console.

### Entry Point
X++ uses the `_Xready` core module and `launch >>` as its structured program entry point.

### Basic Syntax
```xo
@bring core <_Xready>;

core _Xready {
    launch >> {
        execute > ("Hello, X++!");
        return 0;
    };
};
```
**Output:**

```text
Hello, X++!
```


### Interactive smoke test
Copy this complete program into a new `.xo` file, run it, type `Acode`, and press Enter.

```xo
@bring core <_Xready>;

core _Xready {
    launch >> {
        vault name: string = inva < ("Your name: ");
        execute > ("Hello, ", name);
        return 0;
    };
};
```

Expected output: `Hello, Acode` after the input is submitted.

#### 1. Core Modules
Import core modules using `@bring`.

```xo
@bring core <_Xready>;
@bring core <_Xmath>;
@bring core <_Xfunction>;
@bring core <_Xplay>;
```

#### 2. Variables
Use `vault` to declare mutable variables and `lock` to declare immutable variables.

```xo
vault name: string = "xzsilent";
vault age: int = 18;
lock language: string = "X++";
```

#### 3. Output
Use `execute >` to display output.

```xo
execute > ("Hello X++!");
execute > ("Name: ", name);
```

#### 4. Input
Use `inva <` to receive user input.

```xo
vault name: string = inva < ("Your name: ");
execute > ("Hello, ", name);
```

#### 5. String Interpolation
Use `xo()` with `<{}>` expressions to format strings.

```xo
vault name: string = "xzsilent";

execute > xo("Hello, <{name}>!");
```

#### 6. Conditional Statements
Use `if >>`, `elif >>`, and `else` to control program flow.

```xo
vault value: int = 85;

if >> (value >= 80) {
    execute > ("Excellent!");
} elif >> (value >= 60) {
    execute > ("Good!");
} else {
    execute > ("Keep learning!");
};
```

#### 7. Functions
Use `funct` to define reusable functions.

```xo
@bring core <_Xfunction>;

funct _greet(name: string): void {
    execute > xo("Hello, <{name}>!");
};
```

#### 8. Arithmetic
Import `_Xmath` to use arithmetic expressions.

```xo
@bring core <_Xmath>;

vault results: int = 10 + 5;

execute > ("Result: ", results);
```

### Complete Example
```xo
@bring core <_Xready>;

core _Xready {
    launch >> {
        execute > ("Welcome to X++!");
        execute > ("Version: 0.3.7");
        execute > ("X++ System: READY");
        return 0;
    };
};
```

**Output:**
```text
Welcome to X++!
Version: 0.3.7
X++ System: READY
```

---

## Indonesian

### Gambaran Umum
X++ Language Support menghadirkan X++ langsung ke Acode, memungkinkan pengembang menulis dan menjalankan program X++.

### Fitur
- Syntax highlighting X++.
- Autocomplete cerdas.
- Dukungan file `.xo`.
- Console khusus X++.
- Input dan output langsung di console.
- Dukungan modul inti.

### Kompatibilitas
Acode 1.12.0 (version code 970) atau lebih baru, dengan WebView yang mendukung module worker dan WebAssembly. Compiler X++ disertakan di plugin.

### Cara Penggunaan
1. Instal X++ Language Support di Acode.
2. Buat file baru dengan ekstensi `.xo`.
3. Tulis program X++.
4. Buka file .xo dan tekan tombol Run di Acode. Alternatif: buka command palette lalu pilih **X++: Run current file**.
5. Lihat hasilnya di console khusus X++.

### Entry Point
X++ menggunakan modul inti `_Xready` dan `launch >>` sebagai titik awal eksekusi program yang terstruktur.


### Sintaks Dasar
```xo
@bring core <_Xready>;

core _Xready {
    launch >> {
        execute > ("Halo, X++!");
        return 0;
    };
};
```

**Output:**
```text
Halo, X++!
```

#### 1. Modul Inti
Gunakan `@bring` untuk mengimpor modul inti.

```xo
@bring core <_Xready>;
@bring core <_Xmath>;
@bring core <_Xfunction>;
@bring core <_Xplay>;
```

#### 2. Variabel
Gunakan `vault` untuk variabel yang dapat diubah dan `lock` untuk variabel yang tidak dapat diubah.

```xo
vault nama: string = "xzsilent";
vault umur: int = 18;
lock bahasa: string = "X++";
```

#### 3. Output
Gunakan `execute >` untuk menampilkan keluaran.

```xo
execute > ("Halo, X++!");
execute > ("Nama: ", nama);
```

#### 4. Input
Gunakan `inva <` untuk menerima masukan dari pengguna.

```xo
vault nama: string = inva < ("Masukkan nama: ");
execute > ("Halo, ", nama);
```

#### 5. Interpolasi String
Gunakan `xo()` dengan ekspresi `<{}>` untuk menyisipkan nilai ke dalam teks.

```xo
vault nama: string = "xzsilent";

execute > xo("Halo, <{nama}>!");
```

#### 6. Percabangan
Gunakan `if >>`, `elif >>`, dan `else` untuk mengatur alur program berdasarkan kondisi.

```xo
vault nilai: int = 85;

if >> (nilai >= 80) {
    execute > ("Sangat bagus!");
} elif >> (nilai >= 60) {
    execute > ("Bagus!");
} else {
    execute > ("Terus belajar!");
};
```

#### 7. Fungsi
Gunakan `funct` untuk membuat fungsi yang dapat digunakan kembali.

```xo
@bring core <_Xfunction>;

funct _sapa(nama: string): void {
    execute > xo("Halo, <{nama}>!");
};
```

#### 8. Aritmatika
Impor `_Xmath` untuk menggunakan ekspresi aritmatika.

```xo
@bring core <_Xmath>;

vault hasil: int = 10 + 5;

execute > ("Hasil: ", hasil);
```

### Contoh Program Lengkap
```xo
@bring core <_Xready>;

core _Xready {
    launch >> {
        execute > ("Selamat datang di X++!");
        execute > ("Versi runtime: 0.3.7");
        execute > ("Sistem X++: READY");

        return 0;
    };
};
```

**Output:**
```text
Selamat datang di X++!
Versi runtime: 0.3.7
Sistem X++: READY
```

---

## Developer

**Developed by xzsilent.**
**w/ ZyncXLabs**

**X++ Programming Language v0.3.7**

Copyright (C) 2026 xzsilent. Licensed under GPL-3.0-only, see LICENSE.
